//! The agents: which there are, which models each takes, and the words that the hub and a workspace's runner say to
//! each other about them.

use std::borrow::Cow;

use schemars::{JsonSchema, Schema, SchemaGenerator, json_schema};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::checked::{Not, checked_text, words};
use crate::private_text::looks_private;
use crate::said::{Said, Sentence};
use crate::text::units;

words! {
    /// An agent, in the order the page lists them. How each is run, the runner's adapters say. `server` is the open model that
    /// the server itself has: nobody signs in to it, and whoever runs the server says who may use it.
    #[schemars(rename = "AgentName")]
    Agent, "an agent" {
        Claude = "claude",
        Codex = "codex",
        Grok = "grok",
        Antigravity = "antigravity",
        Copilot = "copilot",
        Opencode = "opencode",
        Server = "server",
    }
}

words! {
    /// The three ways by which an agent could get at the login of its own CLI, each of which a check tries.
    SeparationPoint, "a point of separation" {
        Commands = "commands",
        /// Its tools for files.
        Tools = "tools",
        /// Its own tools for the web.
        Network = "network",
    }
}

words! {
    /// What an assistant's run may be allowed to do to a table, besides reading it.
    TableRight, "a right to a table" {
        Insert = "insert",
        Update = "update",
        Delete = "delete",
    }
}

/// How long an agent stays signed in: always, or for some hours.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Value", into = "Value")]
pub struct StaySignedIn(Option<u8>);

checked_text! {
    /// What a run shows to the hub, and its commands to the socket in the workspace: `br_`, which tells it from every
    /// other token of the hub, and 32 random bytes in base64url.
    RunToken, check_run_token, Not
}

checked_text! {
    /// What a run of the server's own AI shows to the hub for each word of the model: `bm_` and 32 random bytes in
    /// base64url. It ends with the run and opens nothing else, as the program that has it is the agent's.
    ModelKey, check_model_key, Not
}

checked_text! {
    /// The name by which the program that runs the server's model knows it, such as `qwen3.5:32b` or `Qwen/Qwen3.5-27B`.
    /// People see it, and it is a part of a name in the agent's configuration.
    ServedName, check_served_name, Not
}

checked_text! {
    /// The name of a level at which an agent thinks. Which there are, each agent's CLI knows, and the hub.
    Effort, check_effort, Not
}

/// The fewest tokens of a conversation with a model that an agent can work with: it is told some 15,000 before anything is asked
/// of it, and needs as many again to work in.
pub const CONTEXT_LEAST: u32 = 32_768;

/// The model of the server, for one run of [`Agent::Server`].
#[derive(Clone, Serialize, Deserialize)]
pub struct ServedModel {
    pub name: ServedName,
    /// How many tokens a conversation and its next answer have together.
    pub context: u32,
    /// How many of them one answer has at most.
    pub answer: u32,
    pub key: ModelKey,
}

/// The name of a model as one agent takes it ([`Agent::model`]). It is given to the agent's CLI after its own switch,
/// and never reads as another one.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize)]
pub struct ModelName(String);

/// Why a name is no model's for an agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoModelName {
    #[error("a model name has 1 to {} characters", ModelName::MAX)]
    Length,
    #[error(
        r#"letters, digits, ".", "_", ":", "-", "[" and "]", each part starting with a letter or digit, at most {} parts with "/" between them, no ".." and no ":/""#,
        ModelName::PARTS
    )]
    Form,
    #[error(r#"this agent takes a model name without "/""#)]
    Slash,
    #[error(r#"Codex takes a "/" only for its local providers: ollama/<model> or lmstudio/<model>"#)]
    SlashOfCodex,
    #[error("OpenCode takes a model as provider/model, such as openrouter/anthropic/claude-sonnet-4")]
    NoProvider,
}

/// Why a run has no answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RunError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_said: Option<Said>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "RunErrorKind")]
pub enum ErrorKind {
    /// The agent is signed out.
    Auth,
    RateLimit,
    Timeout,
    Cancelled,
    Crash,
    /// The agent is paused, its time is up, or something in the workspace keeps it from running.
    Unavailable,
}

impl RunError {
    pub fn new(kind: ErrorKind, sentence: Sentence) -> Self {
        Self { kind, message: sentence.text, message_said: sentence.said }
    }
}

/// The name a person knows the agent of a run by, for a text about it. A run stays named for an agent that is offered no more.
pub fn label(agent: &str) -> Option<&'static str> {
    match agent {
        "cursor" => Some("Cursor"),
        agent => agent.parse().ok().map(Agent::label),
    }
}

impl Agent {
    /// The most models of one agent that a runner reports.
    const MODELS_MAX: usize = 64;

    /// The name a person knows it by: the service that they pay for or signed up with, the same in every language. Which
    /// program answers for it, the page says where a person connects it.
    pub fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude",
            Self::Codex => "ChatGPT",
            Self::Grok => "Grok",
            Self::Antigravity => "Google AI",
            Self::Copilot => "GitHub Copilot",
            Self::Opencode => "OpenCode",
            Self::Server => "Server AI",
        }
    }

    /// Whether its person signs in to it. The server's own AI is there for whoever may use it.
    pub fn has_sign_in(self) -> bool {
        self != Self::Server
    }

    /// The model that a name stands for with this agent. A name such as `provider/model` is one only for OpenCode, which
    /// takes no other, for Codex with its two local providers, and for the server's own AI.
    pub fn model(self, name: &str) -> Result<ModelName, NoModelName> {
        if !(1..=ModelName::MAX).contains(&units(name)) {
            return Err(NoModelName::Length);
        }
        if !ModelName::has_form(name, ModelName::PARTS) {
            return Err(NoModelName::Form);
        }
        match (self, name.split_once('/')) {
            // Those of the server's own have names of their own, whatever they are called where they run.
            (Self::Server, _) if ServedName::try_from(name.to_owned()).is_err() => Err(NoModelName::Form),
            (Self::Server, _) => Ok(ModelName(name.to_owned())),
            (Self::Opencode, None) => Err(NoModelName::NoProvider),
            (Self::Opencode, Some(_)) | (Self::Codex, Some(("ollama" | "lmstudio", _))) | (_, None) => Ok(ModelName(name.to_owned())),
            (Self::Codex, Some(_)) => Err(NoModelName::SlashOfCodex),
            (_, Some(_)) => Err(NoModelName::Slash),
        }
    }

    /// The models of those that its CLI listed for the account, each once and as many as a report has. The runner reads
    /// them so before it reports them, and the hub again. What looks like an address or a token is left out: it is
    /// the account's own, and not for the page.
    pub fn models<'a>(self, listed: impl IntoIterator<Item = &'a str>) -> Vec<ModelName> {
        let mut models = Vec::new();
        for name in listed {
            let Ok(model) = self.model(name) else { continue };
            if models.len() < Self::MODELS_MAX && !looks_private(name) && !models.contains(&model) {
                models.push(model);
            }
        }
        models
    }
}

impl ModelName {
    /// In UTF-16 units.
    const MAX: usize = 128;
    /// `openrouter/anthropic/claude-sonnet-4` has three.
    const PARTS: usize = 4;

    fn has_form(name: &str, parts: usize) -> bool {
        name.split('/').count() <= parts && name.split('/').all(Self::is_part) && !name.contains("..") && !name.contains(":/")
    }

    /// A part never begins as an option does; the brackets are for names such as `sonnet[1m]`.
    fn is_part(part: &str) -> bool {
        part.starts_with(|c: char| c.is_ascii_alphanumeric()) && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:[]-".contains(&b))
    }
}

impl std::ops::Deref for ModelName {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl StaySignedIn {
    /// The choices, as the page offers them.
    pub const ALL: [Self; 5] = [Self(None), Self(Some(1)), Self(Some(4)), Self(Some(12)), Self(Some(24))];

    /// For how many hours; none is for always.
    pub fn hours(self) -> Option<u8> {
        self.0
    }
}

/// `"always"`, or the hours as a number.
impl From<StaySignedIn> for Value {
    fn from(stay: StaySignedIn) -> Self {
        stay.0.map_or(json!("always"), |hours| json!(hours))
    }
}

impl JsonSchema for StaySignedIn {
    fn schema_name() -> Cow<'static, str> {
        "StaySignedIn".into()
    }

    fn json_schema(_: &mut SchemaGenerator) -> Schema {
        json_schema!({ "description": "For how long an agent stays signed in: always, or so many hours.", "enum": Self::ALL })
    }
}

impl TryFrom<Value> for StaySignedIn {
    type Error = Not;

    fn try_from(value: Value) -> Result<Self, Not> {
        StaySignedIn::ALL.into_iter().find(|stay| crate::json::same(&(*stay).into(), &value)).ok_or(Not("a time to stay signed in"))
    }
}

impl RunToken {
    pub const PREFIX: &str = "br_";
}

impl ModelKey {
    pub const PREFIX: &str = "bm_";
}

impl ServedModel {
    /// Where the hub answers for it, as services for models do: `<this>/chat/completions`.
    pub const AT: &str = "/api/model/v1";
}

fn check_run_token(text: &str) -> Result<(), Not> {
    if text.strip_prefix(RunToken::PREFIX).is_some_and(is_random) { Ok(()) } else { Err(Not("the token of a run")) }
}

fn check_model_key(text: &str) -> Result<(), Not> {
    if text.strip_prefix(ModelKey::PREFIX).is_some_and(is_random) { Ok(()) } else { Err(Not("a key for the server's model")) }
}

fn is_random(text: &str) -> bool {
    text.len() == 43 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// An agent has the name of its provider before it, which is one more part.
fn check_served_name(text: &str) -> Result<(), Not> {
    let is_name = (1..=ServedName::MAX).contains(&text.len()) && ModelName::has_form(text, ModelName::PARTS - 1);
    if is_name { Ok(()) } else { Err(Not("the name of a model")) }
}

impl ServedName {
    const MAX: usize = 100;
}

fn check_effort(text: &str) -> Result<(), Not> {
    let is_own = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-';
    // It is an argument of a CLI's, and never an option.
    if text.len() <= 32 && text.starts_with(|c: char| c.is_ascii_lowercase()) && text.bytes().all(is_own) { Ok(()) } else { Err(Not("a level of thinking")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_is_named_for_an_agent_that_left_too() {
        assert_eq!(["claude", "cursor", "Claude"].map(label), [Some("Claude"), Some("Cursor"), None]);
        assert!("cursor".parse::<Agent>().is_err());
    }

    #[test]
    fn only_some_agents_take_a_model_with_its_provider() {
        let longest = format!("a/{}", "b".repeat(126));
        for (agent, good) in [
            (Agent::Opencode, "openrouter/anthropic/claude-sonnet-4"),
            (Agent::Opencode, "ollama/qwen3.5:32b"),
            (Agent::Opencode, &longest),
            (Agent::Codex, "ollama/gpt-oss:20b"),
            (Agent::Codex, "lmstudio/qwen/qwen3-coder"),
            (Agent::Codex, "gpt-5.5"),
        ] {
            assert_eq!(agent.model(good).as_deref(), Ok(good));
        }
        assert_eq!(Agent::Opencode.model("claude-sonnet-4"), Err(NoModelName::NoProvider));
        assert_eq!(Agent::Codex.model("openrouter/x"), Err(NoModelName::SlashOfCodex));
        for agent in [Agent::Claude, Agent::Copilot, Agent::Grok, Agent::Antigravity] {
            assert_eq!(agent.model("openrouter/anthropic/claude-sonnet-4"), Err(NoModelName::Slash), "{agent}");
            assert!(agent.model("sonnet[1m]").is_ok(), "{agent}");
        }
        for bad in ["", &format!("{longest}b")] {
            assert_eq!(Agent::Opencode.model(bad), Err(NoModelName::Length), "{bad}");
        }
    }

    #[test]
    fn a_model_is_never_an_option_a_path_or_an_address() {
        for bad in [
            "-x",
            "--model",
            "a/-x",
            "..",
            "a..b",
            "ollama/..",
            "ollama/a..b",
            "/a",
            "a/",
            "a//b",
            "a b",
            "a\tb",
            "a\nb",
            "a\0b",
            "a\x1bb",
            "http://x",
            "http:/evil.example",
            "a:/b",
            "a\\b",
            "a/b/c/d/e",
            ".hidden/x",
            "x/.hidden",
            "ä",
        ] {
            for agent in [Agent::Opencode, Agent::Codex, Agent::Claude] {
                assert_eq!(agent.model(bad), Err(NoModelName::Form), "{agent} {bad:?}");
            }
        }
    }

    #[test]
    fn a_list_of_models_has_each_once_and_nothing_private() {
        let listed = ["opus", "x y", "opus", "sk-ant-1234567890", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7", "haiku"];
        assert_eq!(serde_json::to_value(Agent::Claude.models(listed)).unwrap(), json!(["opus", "haiku"]));
        let many: Vec<String> = (0..70).map(|i| format!("m{i}")).collect();
        assert_eq!(Agent::Grok.models(many.iter().map(String::as_str)).len(), 64);
    }

    #[test]
    fn an_agent_stays_signed_in_for_a_choice_of_hours() {
        let read = |value: Value| serde_json::from_value::<StaySignedIn>(value).ok().map(StaySignedIn::hours);
        assert_eq!([json!("always"), json!(12), json!(4.0)].map(read), [Some(None), Some(Some(12)), Some(Some(4))]);
        for none in [json!(2), json!("12"), json!(null), json!(-1), json!(1.5)] {
            assert_eq!(read(none.clone()), None, "{none}");
        }
        assert_eq!(serde_json::to_value(StaySignedIn::ALL).unwrap(), json!(["always", 1, 4, 12, 24]));
    }

    #[test]
    fn a_runs_token_is_told_from_every_other() {
        let token = |prefix: &str, length: usize| RunToken::try_from(format!("{prefix}{}", "a".repeat(length))).is_ok();
        assert_eq!([token("br_", 43), token("bw_", 43), token("br_", 42), token("br_", 44), token("", 46)], [true, false, false, false, false]);
        let key = |prefix: &str| ModelKey::try_from(format!("{prefix}{}", "a".repeat(43))).is_ok();
        assert_eq!([key("bm_"), key("br_")], [true, false]);
    }

    #[test]
    fn the_servers_own_models_have_plain_names() {
        let is_name = |name: &str| ServedName::try_from(name.to_owned()).is_ok() && Agent::Server.model(name).is_ok();
        for good in ["muse-glimmer-1.5-30b", "qwen3.5:32b", "Qwen/Qwen3.5-27B", "org/Qwen/Qwen3.5-27B"] {
            assert!(is_name(good), "{good}");
        }
        for bad in ["", "-x", "a/b/c/d", "a b", "../x", "http://x", "/models/x.gguf", &"a".repeat(101)] {
            assert!(!is_name(bad), "{bad}");
        }
    }
}
