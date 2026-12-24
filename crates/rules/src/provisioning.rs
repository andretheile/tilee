//! What the hub and the provisioners of its machines say to each other: a job, how far it is, how it ended, and what a
//! machine has. Whatever comes in is checked here, and is what it says from then on.
//!
//! The hub writes a [`Delivery`] into the stream of a machine, and the provisioner answers with [`Report`]s and sends its
//! [`Inventory`].

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_clock::Time;

use crate::addresses::Handle;
use crate::checked::{Not, checked_text};
use crate::hash::sha256;

checked_text! {
    /// What a machine is called, in the form of a handle, so that it is safe in a label of Docker's.
    MachineName, check_machine, Not
}

checked_text! {
    /// An id is one job for good.
    JobId, check_job, Not
}

fn check_machine(text: &str) -> Result<(), Not> {
    Handle::try_from(text).map(drop).map_err(|_| Not("a machine's name"))
}

fn check_job(text: &str) -> Result<(), Not> {
    if is_after("pj_", 22, text) { Ok(()) } else { Err(Not("a job's id: pj_ and 22 url-safe characters")) }
}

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
    /// What tells which token is meant, to somebody who has it too.
    pub fn mark(&self) -> String {
        sha256(&self.0)[..16].to_owned()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Create,
    Remove,
    /// For a workspace that sleeps, as `Stop`.
    Start,
    Stop,
}

impl Kind {
    /// Whether it is about a workspace that sleeps.
    pub fn is_sleep(self) -> bool {
        matches!(self, Self::Start | Self::Stop)
    }
}

/// How far the making of a workspace is, as the first visit's page shows it.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    Network,
    Volumes,
    Prepare,
    Start,
}

/// Why a job failed, in the words that the hub knows.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Code {
    InvalidJob,
    Busy,
    ExistsUnmanaged,
    NotManaged,
    Full,
    MemoryBudget,
    ImageMissing,
    HubMissing,
    PrepareFailed,
    StartFailed,
    DockerError,
}

/// Written as in JSON.
macro_rules! as_in_json {
    ($($name:ident),*) => {$(
        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.serialize(f)
            }
        }
    )*};
}
as_in_json!(Kind, Step, Code);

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

/// Why something is no job. The reason names nothing that stood in it, so that it can be logged and sent back.
#[derive(Debug)]
pub struct NoJob {
    /// Whom to answer, when at least that could be read.
    pub id: Option<JobId>,
    pub reason: String,
}

impl Delivery {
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
    pub code: Option<Code>,
    pub message: String,
    pub image: String,
}

/// The longest message the hub takes.
const MESSAGE_LIMIT: usize = 500;

impl End {
    pub fn new(code: Option<Code>, message: &str, image: &str) -> Self {
        Self { ok: code.is_none(), code, message: redact(message).chars().take(MESSAGE_LIMIT).collect(), image: image.to_owned() }
    }
}

/// How a job goes, as the hub is told: a job is held or not before it is accepted, and accepted before anything of it
/// is done.
#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Report {
    /// It waits for the day's limit, until a moment that is known, or for the administrator.
    Held {
        until: Option<Time>,
    },
    /// It has its place. A `create` names the token that it goes on with by its [mark](WorkspaceToken::mark).
    Accepted {
        token: Option<String>,
    },
    Step(Step),
    /// Also instead of accepting it.
    Ended(End),
}

impl Serialize for Report {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        #[serde(untagged)]
        enum Body<'a> {
            Held {
                held: bool,
                until: Option<Time>,
            },
            Accepted {
                step: &'a str,
                #[serde(skip_serializing_if = "Option::is_none")]
                token: Option<&'a str>,
            },
            Step {
                step: Step,
            },
            Ended {
                done: bool,
                #[serde(flatten)]
                end: &'a End,
            },
        }
        let body = match self {
            Self::Held { until } => Body::Held { held: true, until: *until },
            Self::Accepted { token } => Body::Accepted { step: "accepted", token: token.as_deref() },
            Self::Step(step) => Body::Step { step: *step },
            Self::Ended(end) => Body::Ended { done: true, end },
        };
        body.serialize(serializer)
    }
}

/// What a machine has.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub struct Inventory {
    pub machine: MachineName,
    pub workspaces: Vec<Workspace>,
    pub capacity: Capacity,
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub handle: Handle,
    pub running: bool,
    /// Whether the hub may have it removed.
    pub managed: bool,
    /// Its limit, in bytes.
    pub memory: u64,
    /// When the volumes of one that was removed are deleted.
    pub delete_at: Option<Time>,
    /// Whether it may be stopped and started. Not said where workspaces never sleep.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sleep: Option<bool>,
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capacity {
    pub max_workspaces: usize,
    pub workspaces: usize,
    pub memory_budget: u64,
    pub memory_committed: u64,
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
        let made = Delivery::read(&json!({"id": ID, "type": "create", "handle": "ann", "token": token()}).to_string()).unwrap();
        assert_eq!((made.job.kind, made.job.handle.to_string(), made.token.unwrap().secret().to_owned()), (Kind::Create, "ann".into(), token()));
        for kind in ["remove", "start", "stop"] {
            let job = Delivery::read(&json!({"id": ID, "type": kind, "handle": "a_-9"}).to_string()).unwrap();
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
        assert_eq!(written(Report::Accepted { token: Some("0123".into()) }), r#"{"step":"accepted","token":"0123"}"#);
        assert_eq!(written(Report::Accepted { token: None }), r#"{"step":"accepted"}"#);
        assert_eq!(written(Report::Step(Step::Prepare)), r#"{"step":"prepare"}"#);
        let end = End::new(Some(Code::MemoryBudget), "Too much.", "board-workspace:latest");
        assert_eq!(written(Report::Ended(end)), r#"{"done":true,"ok":false,"code":"memory_budget","message":"Too much.","image":"board-workspace:latest"}"#);
        let end = End::new(None, "Made.", "i");
        assert_eq!(written(Report::Ended(end)), r#"{"done":true,"ok":true,"code":null,"message":"Made.","image":"i"}"#);
    }

    #[test]
    fn an_inventory_is_written_as_the_hub_reads_it() {
        let workspace = |sleep| Workspace { handle: "ann".try_into().unwrap(), running: true, managed: false, memory: 5, delete_at: None, sleep };
        let capacity = Capacity { max_workspaces: 8, workspaces: 2, memory_budget: 20, memory_committed: 10 };
        let inventory = Inventory { machine: "main".try_into().unwrap(), workspaces: vec![workspace(None), workspace(Some(true))], capacity };
        assert_eq!(
            serde_json::to_value(inventory).unwrap(),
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
        assert_eq!(token.mark(), &sha256(token.secret())[..16]);
        assert_eq!(Code::ExistsUnmanaged.to_string(), "exists_unmanaged");
    }
}
