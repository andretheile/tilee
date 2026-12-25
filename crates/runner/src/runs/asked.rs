//! What the hub asks of a run.

use serde::{Deserialize, Deserializer};
use tilee_net::Url;
use tilee_rules::Language;
use tilee_rules::agents::{Agent, Effort, ModelName, RunToken};
use tilee_rules::internet::{Level, Site};
use tilee_rules::names::TileName;
use tilee_rules::passed_files::ATTACHED_PER_MESSAGE;
use tilee_rules::run_paths::RunKind;
use tilee_rules::text::{trim, units};
use tilee_workspace::memory::{self, Read, RunNotes};

use crate::hub::Id;
use crate::uploads::Upload;

/// In UTF-16 units.
const PROMPT_MAX: usize = 32_000;
const OWN_MCP_MAX: usize = 300;

pub struct Asked {
    pub run: Id,
    pub kind: RunKind,
    pub agent: Agent,
    /// What the person wrote, or the routine says.
    pub prompt: String,
    /// It goes to the CLI as it is: a command of the CLI's own, for one.
    pub is_raw: bool,
    pub conversation: Id,
    /// The conversation begins anew with it.
    pub is_new: bool,
    /// What the person chose. Without, it is the CLI's own.
    pub model: Option<ModelName>,
    pub effort: Option<Effort>,
    /// What its commands show to the hub, by the runner's hand.
    pub token: RunToken,
    /// How much of the internet the assistant's own tools have.
    pub internet: (Level, Vec<Site>),
    pub files: Vec<Upload>,
    /// In which the person wants to be answered, if they ever chose one.
    pub language: Option<Language>,
    /// Which notes the assistant works with.
    pub notes: Option<RunNotes>,
    /// Where apps get at this board.
    pub own_mcp: Option<Url>,
}

impl Asked {
    pub fn is_builders(&self) -> bool {
        self.kind == RunKind::Builder
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Assistant,
    Builder,
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Origin {
    #[default]
    Chat,
    Routine,
}

/// Whose notes: all of them, or those of some tiles and folders.
#[derive(Deserialize)]
struct Notes {
    /// The board's without one.
    #[serde(deserialize_with = "Option::deserialize")]
    own: Option<TileName>,
    read: Whose,
    #[serde(default)]
    make: Vec<TileName>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Whose {
    All(memory::All),
    Of(Vec<TileName>),
}

impl From<Notes> for RunNotes {
    fn from(Notes { own, read, make }: Notes) -> Self {
        let texts = |names: Vec<TileName>| names.iter().map(ToString::to_string).collect();
        let read = match read {
            Whose::All(all) => Read::All(all),
            Whose::Of(names) => Read::Of(texts(names)),
        };
        Self { own: own.map(|own| own.to_string()), read, make: texts(make) }
    }
}

impl<'de> Deserialize<'de> for Asked {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Form {
            run: Id,
            agent: Agent,
            #[serde(default)]
            prompt: String,
            conversation: Id,
            #[serde(default)]
            new_conversation: bool,
            mode: Mode,
            #[serde(default)]
            origin: Origin,
            #[serde(deserialize_with = "Option::deserialize")]
            model: Option<String>,
            #[serde(deserialize_with = "Option::deserialize")]
            effort: Option<Effort>,
            run_token: RunToken,
            internet: Option<String>,
            #[serde(default)]
            sites: Vec<String>,
            #[serde(default)]
            raw: bool,
            attachments: Option<Vec<Upload>>,
            language: Option<String>,
            notes: Option<Notes>,
            own_mcp: Option<String>,
        }
        let form = Form::deserialize(deserializer)?;
        let no = |why: &str| Err(serde::de::Error::custom(why));
        let kind = match (form.mode, form.origin) {
            (Mode::Assistant, Origin::Chat) => RunKind::Assistant,
            (Mode::Assistant, Origin::Routine) => RunKind::Routine,
            (Mode::Builder, Origin::Chat) => RunKind::Builder,
            (Mode::Builder, Origin::Routine) => return no("a routine runs as the assistant"),
        };
        let files = form.attachments.unwrap_or_default();
        if units(&form.prompt) > PROMPT_MAX || trim(&form.prompt).is_empty() && files.is_empty() {
            return no("a run needs a prompt, or files");
        }
        if files.len() > ATTACHED_PER_MESSAGE {
            return no("too many files at once");
        }
        if kind != RunKind::Builder && form.notes.is_none() {
            return no("a run of the assistant needs to know its notes");
        }
        let model = form.model.map(|model| form.agent.model(&model)).transpose().map_err(serde::de::Error::custom)?;
        // A level that nobody here knows is none.
        let level = form.internet.and_then(|level| level.parse().ok()).unwrap_or(Level::Off);
        let mut sites: Vec<Site> = Vec::new();
        for site in form.sites.iter().filter_map(|site| Site::try_from(site.as_str()).ok()) {
            if level == Level::Sites && sites.len() < Site::MAX && !sites.contains(&site) {
                sites.push(site);
            }
        }
        let own_mcp = form.own_mcp.filter(|url| url.len() <= OWN_MCP_MAX).and_then(|url| Url::parse(&url).ok()).filter(|url| matches!(url.scheme(), "http" | "https"));
        Ok(Self {
            run: form.run,
            kind,
            agent: form.agent,
            prompt: form.prompt,
            // A routine's text begins with a line of the hub's.
            is_raw: form.raw && kind != RunKind::Routine,
            conversation: form.conversation,
            is_new: form.new_conversation,
            model,
            effort: form.effort,
            token: form.run_token,
            internet: (level, sites),
            files,
            language: form.language.and_then(|language| language.parse().ok()),
            notes: form.notes.filter(|_| kind != RunKind::Builder).map(Into::into),
            own_mcp,
        })
    }
}

#[cfg(test)]
pub mod tests {
    use serde_json::{Value, json};

    use super::*;

    pub fn asked(more: Value) -> Result<Asked, String> {
        let mut form = json!({
            "run": "r1", "agent": "claude", "prompt": "Hello", "conversation": "c1", "mode": "assistant", "origin": "chat", "model": null, "effort": null,
            "runToken": format!("br_{}", "x".repeat(43)), "notes": { "own": null, "read": "all" },
        });
        for (name, value) in more.as_object().unwrap() {
            form[name] = value.clone();
        }
        serde_json::from_value(form).map_err(|error| error.to_string())
    }

    #[test]
    fn a_run_is_asked_for_in_full_or_not_at_all() {
        for (more, why) in [
            (json!({ "mode": "other" }), "unknown variant `other`"),
            (json!({ "mode": "builder", "origin": "routine" }), "a routine runs as the assistant"),
            (json!({ "prompt": " " }), "a run needs a prompt, or files"),
            (json!({ "prompt": "ä".repeat(PROMPT_MAX + 1) }), "a run needs a prompt, or files"),
            (json!({ "runToken": "bw_x" }), "the token of a run"),
            (json!({ "model": "openrouter/x" }), "this agent takes a model name without"),
            (json!({ "effort": "--x" }), "a level of thinking"),
            (json!({ "notes": null }), "needs to know its notes"),
            (json!({ "notes": { "own": "../board", "read": "all" } }), "name"),
            (json!({ "notes": { "own": null, "read": "some" } }), "did not match"),
            (json!({ "run": "a/b" }), "not an id"),
        ] {
            let refused = asked(more.clone()).err().unwrap();
            assert!(refused.contains(why), "{more}: {refused}");
        }
    }

    #[test]
    fn what_is_not_understood_gives_nothing_more() {
        let asked = |more| asked(more).unwrap();
        assert_eq!(asked(json!({})).internet, (Level::Off, vec![]));
        assert_eq!(asked(json!({ "internet": "everything", "sites": ["example.org"] })).internet, (Level::Off, vec![]));
        let sites = asked(json!({ "internet": "sites", "sites": ["example.org", "http://x", "example.org", "*.example.net"] })).internet;
        assert_eq!((sites.0, sites.1.iter().map(ToString::to_string).collect::<Vec<_>>()), (Level::Sites, vec!["example.org".into(), "*.example.net".into()]));
        assert!(asked(json!({ "language": "tlh", "ownMcp": "file:///x" })).language.is_none());
        assert_eq!(asked(json!({ "ownMcp": "http://board.example/mcp" })).own_mcp.unwrap().as_str(), "http://board.example/mcp");
        let routine = asked(json!({ "origin": "routine", "raw": true, "notes": { "own": "plants", "read": ["weather"] } }));
        assert!(routine.kind == RunKind::Routine && !routine.is_raw);
        assert_eq!(routine.notes.unwrap().own.as_deref(), Some("plants"));
        assert!(asked(json!({ "mode": "builder", "notes": null, "prompt": "", "attachments": [{ "id": "u", "name": "a", "size": 1 }] })).is_builders());
    }
}
