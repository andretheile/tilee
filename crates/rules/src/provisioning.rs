//! What the hub and the provisioners of its machines say to each other: a job, how far it is, how it ended, and what a
//! machine has. Whatever comes in is checked here, and is what it says from then on.
//!
//! The hub writes a [`Delivery`] into the stream of a machine, and the provisioner answers with [`Report`]s and sends its
//! [`Inventory`]. Both are built from this one description, but a machine may run a version that is older or newer than
//! the hub's: a form that was released stays as it is.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use tilee_clock::Time;

use crate::addresses::Handle;
use crate::checked::{Not, checked_text, words};
use crate::hash::sha256;
use crate::text;

/// Where the hub writes the jobs of a machine, as events of the name [`Delivery::EVENT`] in an answer that does not end.
pub const JOBS: &str = "/api/provisioner/jobs";
/// Takes an [`Inventory`].
pub const INVENTORY: &str = "/api/provisioner/inventory";
/// Takes a [`Command`], and answers with what it [`Printed`].
pub const COMMANDS: &str = "/api/provisioner/admin";

/// Takes the [`Report`]s of a job.
pub fn reports(job: &str) -> String {
    format!("{JOBS}/{job}/events")
}

checked_text! {
    /// What a machine is called, in the form of a handle, so that it is safe in a label of Docker's.
    MachineName, check_machine, Not
}

checked_text! {
    /// An id is one job for good.
    JobId, check_job, Not
}

checked_text! {
    /// Names a token to somebody who has it too: the first characters of its hash.
    Mark, check_mark, Not
}

fn check_machine(text: &str) -> Result<(), Not> {
    Handle::try_from(text).map(drop).map_err(|_| Not("a machine's name"))
}

fn check_job(text: &str) -> Result<(), Not> {
    if is_after("pj_", 22, text) { Ok(()) } else { Err(Not("a job's id: pj_ and 22 url-safe characters")) }
}

fn check_mark(text: &str) -> Result<(), Not> {
    let is = text.len() == MARK && text.bytes().all(|byte| byte.is_ascii_hexdigit());
    if is { Ok(()) } else { Err(Not("the first 16 hexadecimal characters of a token's hash")) }
}

const MARK: usize = 16;

/// A text of `many` url-safe characters after a prefix, as every key of Tilee's is.
fn is_after(prefix: &str, many: usize, text: &str) -> bool {
    text.strip_prefix(prefix).is_some_and(|rest| rest.len() == many && rest.bytes().all(is_url_safe))
}

fn is_url_safe(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}

/// What a workspace shows the hub.
#[derive(Clone, PartialEq, Eq)]
pub struct WorkspaceToken(String);

/// What a provisioner shows the hub.
#[derive(Clone, PartialEq, Eq)]
pub struct ProvisionerToken(String);

/// A token is read and never shown.
macro_rules! token {
    ($name:ident, $prefix:literal, $not:literal) => {
        impl TryFrom<&str> for $name {
            type Error = Not;

            fn try_from(text: &str) -> Result<Self, Not> {
                if is_after($prefix, 43, text) { Ok(Self(text.to_owned())) } else { Err(Not($not)) }
            }
        }

        impl $name {
            pub fn secret(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(stringify!($name))
            }
        }
    };
}
token!(WorkspaceToken, "bw_", "bw_ and 43 url-safe characters");
token!(ProvisionerToken, "bp_", "bp_ and 43 url-safe characters");

impl WorkspaceToken {
    pub fn mark(&self) -> Mark {
        Mark(sha256(&self.0)[..MARK].to_owned())
    }
}

words! {
    /// What is to be done with a workspace.
    Kind, "a kind of job" {
        Create = "create",
        Remove = "remove",
        /// For a workspace that sleeps, as `Stop`.
        Start = "start",
        Stop = "stop",
    }
}

impl Kind {
    /// Whether it is about a workspace that sleeps.
    pub fn is_sleep(self) -> bool {
        matches!(self, Self::Start | Self::Stop)
    }
}

words! {
    /// How far the making of a workspace is, as the first visit's page shows it.
    Step, "a step of a job" {
        Network = "network",
        Volumes = "volumes",
        Prepare = "prepare",
        Start = "start",
    }
}

words! {
    /// Why a job failed.
    Code, "a reason why a job failed" {
        InvalidJob = "invalid_job",
        Busy = "busy",
        ExistsUnmanaged = "exists_unmanaged",
        NotManaged = "not_managed",
        Full = "full",
        MemoryBudget = "memory_budget",
        ImageMissing = "image_missing",
        HubMissing = "hub_missing",
        PrepareFailed = "prepare_failed",
        StartFailed = "start_failed",
        DockerError = "docker_error",
    }
}

words! {
    /// Why the hub does not take a report: its job is in another state there than the report is for.
    Conflict, "a reason why a report is not taken" {
        /// Another copy of the job is on its way, with a token of its own.
        StaleToken = "stale_token",
        /// It cannot be held any more.
        AlreadyAccepted = "already_accepted",
        NotAccepted = "not_accepted",
        JobEnded = "job_ended",
    }
}

/// A job: an id is one job for good, of this kind and for this handle.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct Job {
    pub id: JobId,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub handle: Handle,
}

/// A job as the hub writes it.
#[derive(Debug)]
pub struct Delivery {
    pub job: Job,
    /// With a `create`, and with nothing else.
    pub token: Option<WorkspaceToken>,
}

impl Serialize for Delivery {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Written<'a> {
            #[serde(flatten)]
            job: &'a Job,
            #[serde(skip_serializing_if = "Option::is_none")]
            token: Option<&'a str>,
        }
        Written { job: &self.job, token: self.token.as_ref().map(WorkspaceToken::secret) }.serialize(serializer)
    }
}

/// Why something is no job. The reason names nothing that stood in it, so that it can be logged and sent back.
#[derive(Debug)]
pub struct NoJob {
    /// Whom to answer, when at least that could be read.
    pub id: Option<JobId>,
    pub reason: String,
}

impl Delivery {
    /// The name of the event that it is.
    pub const EVENT: &str = "job";

    /// Exactly a job and nothing besides: one field too many, and it is none.
    pub fn read(text: &str) -> Result<Self, NoJob> {
        let nobody = |reason: &str| NoJob { id: None, reason: reason.into() };
        let value: Value = serde_json::from_str(text).map_err(|_| nobody("the job is not JSON"))?;
        let fields = value.as_object().ok_or_else(|| nobody("the job is not an object"))?;
        let text = |name: &str| fields.get(name).and_then(Value::as_str);
        let id: JobId = text("id").and_then(|id| id.try_into().ok()).ok_or_else(|| nobody("the job's id is not pj_ and 22 url-safe characters"))?;
        let no = |reason: String| NoJob { id: Some(id.clone()), reason };

        let kind = fields.get("type").and_then(|kind| Kind::deserialize(kind).ok()).ok_or_else(|| no("the job's type is not create, remove, start or stop".into()))?;
        let expected: &[&str] = if kind == Kind::Create { &["id", "type", "handle", "token"] } else { &["id", "type", "handle"] };
        if fields.len() != expected.len() || !expected.iter().all(|name| fields.contains_key(*name)) {
            return Err(no(format!("a {kind} job has exactly the fields {}", if kind == Kind::Create { "id, type, handle and token" } else { "id, type and handle" })));
        }
        let handle = text("handle").ok_or_else(|| no("the handle is not text".into()))?;
        let handle: Handle = handle.try_into().map_err(|_| no("the handle is not 1 to 40 characters of a-z, 0-9, _ and -, beginning with a letter or digit".into()))?;
        if handle.is_reserved() {
            return Err(no("the handle is reserved".into()));
        }
        let token = match kind {
            Kind::Create => Some(text("token").unwrap_or_default().try_into().map_err(|not| no(format!("the token is {not}")))?),
            _ => None,
        };
        Ok(Self { job: Job { id, kind, handle }, token })
    }
}

/// How a job ended, as the hub is told and as it is kept until the hub knows.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub struct End {
    pub ok: bool,
    /// Why it failed: with every one that is not `ok`, and with no other.
    pub code: Option<Code>,
    pub message: String,
    pub image: Option<String>,
}

/// The longest message the hub takes.
const MESSAGE_LIMIT: usize = 500;

impl End {
    pub fn new(code: Option<Code>, message: &str, image: &str) -> Self {
        Self { ok: code.is_none(), code, message: redact(message).chars().take(MESSAGE_LIMIT).collect(), image: Some(image.to_owned()) }
    }

    /// Nothing of it can do harm in a terminal or in a mail.
    fn checked(self) -> Result<Self, Not> {
        if self.ok != self.code.is_none() {
            return Err(Not("an end: it is ok, or it has a code"));
        }
        if self.message.chars().count() > MESSAGE_LIMIT {
            return Err(Not("a message of at most 500 characters"));
        }
        if !self.image.as_deref().is_none_or(is_image) {
            return Err(Not("the name of an image"));
        }
        Ok(Self { message: text::trim(&text::spaced(&self.message, text::is_hidden)).to_owned(), ..self })
    }
}

/// The name of an image, as Docker writes it.
fn is_image(text: &str) -> bool {
    let is_first = |byte: u8| byte.is_ascii_alphanumeric();
    text.len() <= 255 && text.bytes().next().is_some_and(is_first) && text.bytes().all(|byte| is_first(byte) || b"._/:@-".contains(&byte))
}

/// How a job goes, as the hub is told: a job is held or not before it is accepted, and accepted before anything of it
/// is done.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(into = "Body", try_from = "Body")]
pub enum Report {
    /// It waits for the day's limit, until a moment that is known, or for the administrator.
    Held {
        until: Option<Time>,
    },
    /// It has its place. A `create` names the token that it goes on with.
    Accepted {
        token: Option<Mark>,
    },
    Step(Step),
    /// Also instead of accepting it.
    Ended(End),
}

impl Report {
    /// What it has to be, for whoever sent something else.
    pub const FORM: &str = r#"the body is { "step": "accepted" | "network" | "volumes" | "prepare" | "start" } (accepted of a create also with "token": the first 16 hexadecimal characters of its SHA-256), { "held": true, "until" }, or { "done": true, "ok", "code", "message" (at most 500 characters), "image" }"#;
}

/// A report as it is written.
#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Body {
    Accepted {
        step: Accepted,
        #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "no_null")]
        token: Option<Mark>,
    },
    Step {
        step: Step,
    },
    Held {
        held: bool,
        until: Option<Time>,
    },
    Ended {
        done: bool,
        ok: bool,
        code: Option<Code>,
        #[serde(default)]
        message: String,
        image: Option<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Accepted {
    Accepted,
}

/// Where it stands, it says something.
fn no_null<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Mark>, D::Error> {
    Mark::deserialize(from).map(Some)
}

impl From<Report> for Body {
    fn from(report: Report) -> Self {
        match report {
            Report::Held { until } => Self::Held { held: true, until },
            Report::Accepted { token } => Self::Accepted { step: Accepted::Accepted, token },
            Report::Step(step) => Self::Step { step },
            Report::Ended(End { ok, code, message, image }) => Self::Ended { done: true, ok, code, message, image },
        }
    }
}

impl TryFrom<Body> for Report {
    type Error = Not;

    fn try_from(body: Body) -> Result<Self, Not> {
        match body {
            Body::Held { held: true, until } => Ok(Self::Held { until }),
            Body::Accepted { step: Accepted::Accepted, token } => Ok(Self::Accepted { token }),
            Body::Step { step } => Ok(Self::Step(step)),
            Body::Ended { done: true, ok, code, message, image } => End { ok, code, message, image }.checked().map(Self::Ended),
            Body::Held { .. } | Body::Ended { .. } => Err(Not("a report")),
        }
    }
}

/// What a machine has.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Inventory {
    pub machine: MachineName,
    pub workspaces: Vec<Workspace>,
    pub capacity: Capacity,
}

impl Inventory {
    /// What it has to be, for whoever sent something else.
    pub const FORM: &str = r#"the body is { "machine", "workspaces": [{ "handle", "running", "managed", "memory", "deleteAt" }], "capacity": { "maxWorkspaces", "workspaces", "memoryBudget", "memoryCommitted" } }"#;
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Workspace {
    pub handle: Handle,
    pub running: bool,
    /// Whether the hub may have it removed.
    pub managed: bool,
    /// Its limit, in bytes; 0 when it has none.
    #[serde(default, deserialize_with = "limit")]
    pub memory: u64,
    /// When the volumes of one that was removed are deleted.
    pub delete_at: Option<Time>,
    /// Whether it may be stopped and started. Not said where workspaces never sleep.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sleep: Option<bool>,
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Capacity {
    pub max_workspaces: usize,
    pub workspaces: usize,
    #[serde(deserialize_with = "bytes")]
    pub memory_budget: u64,
    #[serde(deserialize_with = "bytes")]
    pub memory_committed: u64,
}

fn limit<'de, D: Deserializer<'de>>(from: D) -> Result<u64, D::Error> {
    Ok(Option::deserialize(from)?.map_or(0, |Size(bytes)| bytes))
}

fn bytes<'de, D: Deserializer<'de>>(from: D) -> Result<u64, D::Error> {
    Size::deserialize(from).map(|Size(bytes)| bytes)
}

/// So many bytes, said as a number or as Docker writes them (`1536m`, `12g`): the hub has always taken both.
#[derive(Deserialize)]
#[serde(try_from = "Said")]
struct Size(u64);

#[derive(Deserialize)]
#[serde(untagged)]
enum Said {
    Bytes(u64),
    Text(String),
}

impl TryFrom<Said> for Size {
    type Error = Not;

    fn try_from(said: Said) -> Result<Self, Not> {
        const WRONG: Not = Not("a size such as 1536m");
        let text = match said {
            Said::Bytes(bytes) => return Ok(Self(bytes)),
            Said::Text(text) => text,
        };
        let (number, shift) = match text.bytes().last().map(|last| b"bkmgt".iter().position(|unit| *unit == last.to_ascii_lowercase())) {
            Some(Some(unit)) => (&text[..text.len() - 1], 10 * unit),
            _ => (&*text, 0),
        };
        let (whole, part) = number.split_once('.').unwrap_or((number, "0"));
        let is_number = |digits: &str, most| (1..=most).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit());
        if !is_number(whole, 15) || !is_number(part, 3) {
            return Err(WRONG);
        }
        let thousandths = format!("{whole}{part:0<3}").parse::<u128>().map_err(|_| WRONG)? << shift;
        u64::try_from(thousandths / 1000).map(Self).map_err(|_| WRONG)
    }
}

/// One of the hub's own commands for the administrator, asked for by a script on a machine that has no hub.
#[derive(Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub args: Vec<String>,
}

/// How a command ended, and what it wrote.
#[derive(Clone, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub struct Printed {
    pub code: u8,
    pub out: Vec<String>,
    pub err: Vec<String>,
}

/// Replaces whatever looks like one of Tilee's tokens: text that leaves the provisioner, to its log or to the hub, goes
/// through here.
pub fn redact(text: &str) -> String {
    let mut clean = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('b') {
        let (before, from) = rest.split_at(at);
        clean.push_str(before);
        let bytes = from.as_bytes();
        let is_marked = bytes.get(1).is_some_and(u8::is_ascii_lowercase) && bytes.get(2) == Some(&b'_');
        let secret = if is_marked { bytes[3..].iter().take_while(|byte| is_url_safe(**byte)).count() } else { 0 };
        let end = if secret >= 16 { 3 + secret } else { 1 };
        clean.push_str(if secret >= 16 { "[token]" } else { "b" });
        rest = &from[end..];
    }
    clean + rest
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const ID: &str = "pj_0123456789abcdefghijkl";

    fn token() -> String {
        format!("bw_{}", "t".repeat(43))
    }

    fn reason(job: &Value) -> String {
        Delivery::read(&job.to_string()).unwrap_err().reason
    }

    #[test]
    fn a_job_is_exactly_a_job() {
        let written = json!({"id": ID, "type": "create", "handle": "ann", "token": token()}).to_string();
        let made = Delivery::read(&written).unwrap();
        assert_eq!(serde_json::to_string(&made).unwrap(), written);
        assert_eq!((made.job.kind, made.job.handle.to_string(), made.token.unwrap().secret().to_owned()), (Kind::Create, "ann".into(), token()));
        for kind in ["remove", "start", "stop"] {
            let written = json!({"id": ID, "type": kind, "handle": "a_-9"});
            let job = Delivery::read(&written.to_string()).unwrap();
            assert_eq!(serde_json::to_value(&job).unwrap(), written);
            assert_eq!((job.job.kind.to_string(), job.token.is_none()), (kind.into(), true));
        }

        let create = |field: &str, value: Value| {
            let mut job = json!({"id": ID, "type": "create", "handle": "ann", "token": token()});
            job[field] = value;
            reason(&job)
        };
        assert_eq!(create("image", json!("evil")), "a create job has exactly the fields id, type, handle and token");
        assert_eq!(create("__proto__", json!({})), "a create job has exactly the fields id, type, handle and token");
        assert_eq!(create("type", json!("exec")), "the job's type is not create, remove, start or stop");
        assert_eq!(create("type", json!(null)), "the job's type is not create, remove, start or stop");
        assert_eq!(create("handle", json!(7)), "the handle is not text");
        for handle in ["", "-ann", "Ann", "a b", "ann\n", "ann;rm", "$(id)", "ä", &"a".repeat(41)] {
            assert_eq!(create("handle", json!(handle)), "the handle is not 1 to 40 characters of a-z, 0-9, _ and -, beginning with a letter or digit", "{handle:?}");
        }
        for not in [json!(null), json!("bw_short"), json!(format!("bp_{}", "t".repeat(43))), json!(format!("{} ", token()))] {
            assert!(create("token", not).starts_with("the token is not"));
        }
        assert_eq!(reason(&json!({"id": ID, "type": "remove", "handle": "ann", "token": token()})), "a remove job has exactly the fields id, type and handle");
    }

    #[test]
    fn who_is_answered_is_known_only_with_an_id() {
        for text in ["", "{", "[]", "null", "7", "{}", r#"{"id":7}"#, r#"{"id":"pj_short","type":"remove","handle":"ann"}"#] {
            assert!(Delivery::read(text).unwrap_err().id.is_none(), "{text}");
        }
        assert_eq!(Delivery::read(&json!({"id": ID, "type": "exec"}).to_string()).unwrap_err().id.unwrap().to_string(), ID);
    }

    #[test]
    fn no_job_names_a_handle_of_the_servers() {
        for handle in ["ab", "local", "nutzungsbedingungen"] {
            assert_eq!(reason(&json!({"id": ID, "type": "remove", "handle": handle})), "the handle is reserved");
        }
    }

    #[test]
    fn a_report_is_written_as_the_hub_reads_it() {
        let written = |report: Report| serde_json::to_string(&report).unwrap();
        assert_eq!(written(Report::Held { until: None }), r#"{"held":true,"until":null}"#);
        assert_eq!(written(Report::Held { until: Some(Time(0)) }), r#"{"held":true,"until":"1970-01-01T00:00:00.000Z"}"#);
        assert_eq!(written(Report::Accepted { token: Some("0123456789abCDEF".try_into().unwrap()) }), r#"{"step":"accepted","token":"0123456789abCDEF"}"#);
        assert_eq!(written(Report::Accepted { token: None }), r#"{"step":"accepted"}"#);
        assert_eq!(written(Report::Step(Step::Prepare)), r#"{"step":"prepare"}"#);
        let end = End::new(Some(Code::MemoryBudget), "Too much.", "board-workspace:latest");
        assert_eq!(written(Report::Ended(end)), r#"{"done":true,"ok":false,"code":"memory_budget","message":"Too much.","image":"board-workspace:latest"}"#);
        let end = End::new(None, "Made.", "i");
        assert_eq!(written(Report::Ended(end)), r#"{"done":true,"ok":true,"code":null,"message":"Made.","image":"i"}"#);
    }

    #[test]
    fn a_report_is_read_as_it_was_written_and_checked() {
        let read = |body: Value| serde_json::from_slice::<Report>(body.to_string().as_bytes()).ok();
        let failed = End::new(Some(Code::Full), "No room.", "board-workspace:latest");
        for report in [
            Report::Held { until: None },
            Report::Held { until: Some(Time(0)) },
            Report::Accepted { token: None },
            Report::Accepted { token: Some("0123456789abcdef".try_into().unwrap()) },
            Report::Step(Step::Volumes),
            Report::Ended(failed),
        ] {
            assert_eq!(read(serde_json::to_value(&report).unwrap()), Some(report));
        }
        let plain = End { ok: true, code: None, message: String::new(), image: None };
        assert_eq!(read(json!({"done": true, "ok": true})), Some(Report::Ended(plain)));
        let Some(Report::Ended(end)) = read(json!({"done": true, "ok": true, "message": " a\u{1b}[31m b\n"})) else { panic!("an end") };
        assert!(!end.message.contains(text::is_hidden) && end.message == end.message.trim(), "{:?}", end.message);

        let end = |field: &str, value: Value| {
            let mut end = json!({"done": true, "ok": false, "code": "full", "message": "", "image": "i"});
            end[field] = value;
            end
        };
        assert!(read(end("ok", json!(false))).is_some());
        for wrong in [
            json!({}),
            json!({"step": "other"}),
            json!({"step": "accepted", "token": null}),
            json!({"step": "accepted", "token": "0123"}),
            json!({"step": "accepted", "token": "0123456789abcdeg"}),
            json!({"step": "network", "token": "0123456789abcdef"}),
            json!({"step": "network", "held": true}),
            json!({"held": false}),
            json!({"held": true, "until": "soon"}),
            json!({"done": true}),
            end("done", json!(false)),
            end("ok", json!(true)),
            end("code", json!(null)),
            end("code", json!("timeout")),
            end("message", json!("ü".repeat(501))),
            end("image", json!("-rm")),
            end("image", json!("a b")),
            end("more", json!(1)),
        ] {
            assert_eq!(read(wrong.clone()), None, "{wrong}");
        }
    }

    #[test]
    fn an_inventory_is_written_as_the_hub_reads_it() {
        let workspace = |sleep| Workspace { handle: "ann".try_into().unwrap(), running: true, managed: false, memory: 5, delete_at: None, sleep };
        let capacity = Capacity { max_workspaces: 8, workspaces: 2, memory_budget: 20, memory_committed: 10 };
        let inventory = Inventory { machine: "main".try_into().unwrap(), workspaces: vec![workspace(None), workspace(Some(true))], capacity };
        let written = serde_json::to_value(&inventory).unwrap();
        assert_eq!(serde_json::from_value::<Inventory>(written.clone()).unwrap(), inventory);
        assert_eq!(
            written,
            json!({
                "machine": "main",
                "workspaces": [
                    {"handle": "ann", "running": true, "managed": false, "memory": 5, "deleteAt": null},
                    {"handle": "ann", "running": true, "managed": false, "memory": 5, "deleteAt": null, "sleep": true},
                ],
                "capacity": {"maxWorkspaces": 8, "workspaces": 2, "memoryBudget": 20, "memoryCommitted": 10},
            })
        );
    }

    #[test]
    fn sizes_are_numbers_or_as_docker_writes_them() {
        let size = |said: Value| serde_json::from_value(said).ok().map(|Size(bytes)| bytes);
        for (said, bytes) in [(json!(5), 5), (json!("7"), 7), (json!("7b"), 7), (json!("1536m"), 1536 << 20), (json!("1.5G"), 3 << 29), (json!("0"), 0)] {
            assert_eq!(size(said), Some(bytes));
        }
        for wrong in [json!(-1), json!(1.5), json!(""), json!("m"), json!("1.5000g"), json!("1.g"), json!("5x"), json!(" 5"), json!("999999999999999t"), json!(null)] {
            assert_eq!(size(wrong.clone()), None, "{wrong}");
        }
        let memory = |workspace: Value| serde_json::from_value::<Workspace>(workspace).unwrap().memory;
        assert_eq!(memory(json!({"handle": "ann", "running": true, "managed": true, "memory": null, "deleteAt": null})), 0);
        assert_eq!(memory(json!({"handle": "ann", "running": true, "managed": true})), 0);
    }

    #[test]
    fn no_token_leaves_the_provisioner() {
        let secret = "x_-9".repeat(4);
        assert_eq!(redact(&format!("a bw_{secret} and bp_{secret}!")), "a [token] and [token]!");
        for harmless in ["", "b", "bw_", "bw_short", "board-ws-bob", "bÄ_0123456789abcdef", "ab bb_012345678901234"] {
            assert_eq!(redact(harmless), harmless);
        }
        assert_eq!(redact(&format!("bbw_{secret}ü")), "b[token]ü");
        let end = End::new(Some(Code::DockerError), &format!("{}ä{}", "ü".repeat(499), token()), "image");
        assert_eq!((end.ok, end.message.chars().count(), end.message.ends_with('ä')), (false, 500, true));
    }

    #[test]
    fn a_token_is_named_by_the_start_of_its_hash() {
        let token: WorkspaceToken = token().as_str().try_into().unwrap();
        assert_eq!(&*token.mark(), &sha256(token.secret())[..16]);
        assert_eq!(Code::ExistsUnmanaged.to_string(), "exists_unmanaged");
    }
}
