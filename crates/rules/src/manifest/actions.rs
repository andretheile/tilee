//! What the buttons of a tile do at a service on the internet: its actions. One script does them all, started anew for each,
//! and it reaches the hosts that stand beside it and no others.
//!
//! The person agrees once to what stands here, and only what they agreed to is run.

use std::collections::BTreeMap;
use std::fmt::{self, Display};
use std::path::Path;

use indexmap::IndexMap;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::run::{Declared, Object, Script};
use super::scripts::is_name;
use super::{Manifest, Parameter, Reading, button, short};
use crate::hash::sha256;
use crate::json;
use crate::projects::{Host, Hosts};
use crate::secrets::SecretName;
use crate::text::first_units;

const ACTIONS_MAX: usize = 20;
const INPUT_MAX: usize = 10;
const TITLE_MAX: usize = 60;

/// The actions of a tile, and what their script gets.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetActions")]
pub struct Actions {
    pub command: String,
    /// All that the script reaches.
    pub hosts: Hosts,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<SecretName>,
    pub can: IndexMap<String, Action>,
}

/// One of them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetAction")]
pub struct Action {
    /// What the person agrees to, in a few words.
    pub title: String,
    /// It changes nothing, so the tile may have it done by itself while the person looks at it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub reads: bool,
    /// What the tile gives it, by name.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub input: IndexMap<String, Parameter>,
}

/// What a person agreed to. It holds for as long as the tile asks for no more.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Agreed {
    hosts: Vec<Host>,
    secrets: Vec<SecretName>,
    /// The actions, and whether each only reads.
    actions: BTreeMap<String, bool>,
}

/// One action, for whoever runs it.
#[derive(Clone, Debug, PartialEq)]
pub struct Acting {
    pub script: Script,
    pub hosts: Hosts,
}

/// Why an action did not run, or came to nothing, as the runner tells the hub.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Failed {
    pub code: Failure,
    /// For whoever builds the tile.
    pub message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    /// Too many others were running.
    Busy,
    /// The tile asks for more than its person agreed to.
    NotAgreed,
    /// There is no such action, or something is wrong with its script.
    NotStartable,
    TooSlow,
    TooLarge,
    BadAnswer,
    /// The script failed. What only a newer runner knows is this as well.
    #[serde(other)]
    Failed,
}

impl Failure {
    pub fn with(self, message: impl Display) -> Failed {
        Failed { code: self, message: message.to_string() }
    }
}

impl Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.serialize(f)
    }
}

impl Actions {
    pub fn agreed(&self) -> Agreed {
        let (mut hosts, mut secrets) = (self.hosts.to_vec(), self.secrets.clone());
        hosts.sort_unstable();
        secrets.sort_unstable();
        Agreed { hosts, secrets, actions: self.can.iter().map(|(name, action)| (name.clone(), action.reads)).collect() }
    }
}

impl Action {
    /// What the script gets of what a tile gave: every value that the action takes, or null in its place. Anything else, and a
    /// value of another kind, is refused.
    pub fn takes(&self, given: &Map<String, Value>) -> Result<Map<String, Value>, String> {
        if let Some(name) = given.keys().find(|name| !self.input.contains_key(*name)) {
            let takes: Vec<_> = self.input.keys().map(String::as_str).collect();
            let takes = if takes.is_empty() { "nothing".to_owned() } else { takes.join(", ") };
            return Err(format!("this action takes no {}: its input is {takes}", json::quoted(first_units(name, 40))));
        }
        let value = |(name, kind): (&String, &Parameter)| {
            let value = given.get(name).cloned().unwrap_or_default();
            kind.fault(&value).map_or(Ok((name.clone(), value)), |what| Err(format!("{name} ({kind}) {what}")))
        };
        self.input.iter().map(value).collect()
    }
}

impl Agreed {
    /// Whether the person agreed to all that these ask for: no action, key or host is new, and none changes something that
    /// only read before.
    pub fn covers(&self, now: &Actions) -> bool {
        self.has(&now.hosts, &now.secrets) && now.can.iter().all(|(name, action)| self.has_action(name, action))
    }

    pub fn has_action(&self, name: &str, action: &Action) -> bool {
        self.actions.get(name).is_some_and(|only_reads| action.reads || !only_reads)
    }

    pub fn has(&self, hosts: &[Host], secrets: &[SecretName]) -> bool {
        hosts.iter().all(|host| self.hosts.contains(host)) && secrets.iter().all(|secret| self.secrets.contains(secret))
    }

    /// Says in one word what a person was shown.
    pub fn digest(&self) -> String {
        sha256(json::stringify(&serde_json::to_value(self).unwrap_or_default()))
    }
}

impl Acting {
    /// The action of the tile in this folder with this name, as its `widget.json` is now; `None` when it has none. It is run
    /// only while the person agreed to it, and to all that its script gets.
    pub fn of(manifest: &Object, name: &str, agreed: &Agreed, folder: &Path) -> Option<Result<Self, Failed>> {
        let actions = manifest.get("actions").and_then(Value::as_object)?;
        let action = actions.get("can").and_then(Value::as_object)?.get(name)?;
        let read = Self::read(manifest, actions, (name, action), folder).map_err(|why| Failure::NotStartable.with(why));
        Some(read.and_then(|(acting, action)| {
            let is_agreed = agreed.has(&acting.hosts, &acting.script.secrets) && agreed.has_action(name, &action);
            if is_agreed { Ok(acting) } else { Err(Failure::NotAgreed.with("the tile asks for more now than was agreed to")) }
        }))
    }

    fn read(manifest: &Object, actions: &Object, (name, action): (&str, &Value), folder: &Path) -> Result<(Self, Action), String> {
        if let Some(why) = not_here(manifest) {
            return Err(why.to_owned());
        }
        let script = Declared { what: "actions", script: Some(actions), manifest }.script(folder)?;
        let hosts = hosts(actions).map_err(|why| format!("\"actions\"{why}"))?;
        let action = self::action(action).map_err(|why| format!("\"actions.can.{name}\"{why}"))?;
        Ok((Self { script, hosts }, action))
    }
}

/// Why a tile like this has no actions, whatever stands in it.
fn not_here(manifest: &Object) -> Option<&'static str> {
    if manifest.contains_key("project") {
        return Some("a tile of a project has no actions yet");
    }
    manifest.contains_key("runsAt").then_some("a tile whose script runs at a connector has no actions yet")
}

fn hosts(actions: &Object) -> Result<Hosts, String> {
    let wrong = || format!(".hosts must be a list of 1 to {} host names that the script calls over https, such as [\"api.example.com\"]", Hosts::MAX);
    let named = actions.get("hosts").and_then(Value::as_array).filter(|hosts| !hosts.is_empty()).ok_or_else(wrong)?;
    let hosts: Option<Vec<Host>> = named.iter().map(|host| host.as_str()?.try_into().ok()).collect();
    hosts.and_then(|hosts| Hosts::try_from(hosts).ok()).ok_or_else(wrong)
}

fn action(value: &Value) -> Result<Action, String> {
    let object = value.as_object().ok_or(" must be { \"title\", \"reads\", \"input\" }")?;
    let title = object.get("title").and_then(|title| short(title, usize::MAX)).ok_or(" needs \"title\": what the person agrees to, such as \"Change the volume\"")?;
    let reads = object.get("reads").map_or(Some(false), Value::as_bool).ok_or(".reads is true (it changes nothing) or false")?;
    let kinds = || format!(".input must name at most {INPUT_MAX} values and what each is: \"text\", \"number\", \"date\" or \"boolean\", such as {{ \"percent\": \"number\" }}");
    let input = match object.get("input") {
        None => IndexMap::new(),
        Some(input) => {
            let input = input.as_object().filter(|input| input.len() <= INPUT_MAX).ok_or_else(kinds)?;
            let value = |(name, kind): (&String, &Value)| if is_name(name, 40, b'_') { Some((name.clone(), kind.as_str()?.parse().ok()?)) } else { None };
            json::entries(input).map(value).collect::<Option<_>>().ok_or_else(kinds)?
        }
    };
    Ok(Action { title: button(&title, TITLE_MAX), reads, input })
}

impl Reading<'_> {
    /// One action that is not right is left out alone. Without its script, or the hosts, there are none.
    pub(super) fn actions(&mut self, value: &Value, manifest: &Object) -> Option<Actions> {
        let read = self.read_actions(value, manifest);
        read.map_err(|why| self.error(format!("{why}; the actions are left out"))).ok()
    }

    fn read_actions(&mut self, value: &Value, manifest: &Object) -> Result<Actions, String> {
        let form = "actions must be { \"command\": \"./action.mjs\", \"hosts\", \"secrets\", \"can\" }";
        let object = value.as_object().ok_or(form)?;
        if let Some(why) = not_here(manifest) {
            return Err(why.to_owned());
        }
        self.unknown_fields("actions", object, &["command", "hosts", "secrets", "can"]);
        let command = object.get("command").and_then(|command| short(command, usize::MAX)).ok_or("actions needs \"command\", such as \"./action.mjs\"")?;
        let hosts = hosts(object).map_err(|why| format!("actions{why}"))?;
        let named = object.get("can").and_then(Value::as_object).filter(|can| (1..=ACTIONS_MAX).contains(&can.len()));
        let named = named.ok_or_else(|| format!("actions.can must name 1 to {ACTIONS_MAX} actions, such as {{ \"play\": {{ \"title\": \"Play and pause\" }} }}"))?;
        let mut can = IndexMap::new();
        for (name, value) in json::entries(named) {
            if !is_name(name, 40, b'-') {
                let name = json::quoted(first_units(name, 40));
                self.error(format!("{name} is not a name of an action: lower case letters, digits and \"-\", starting with a letter, at most 40; the action is left out"));
                continue;
            }
            let part = format!("actions.can.{name}");
            match action(value) {
                Ok(action) => {
                    self.unknown_fields(&part, value.as_object().unwrap_or(object), &["title", "reads", "input"]);
                    can.insert(name.clone(), action);
                }
                Err(why) => self.error(format!("{part}{why}; the action is left out")),
            }
        }
        if can.is_empty() {
            return Err("actions.can has no action that is right".to_owned());
        }
        Ok(Actions { command, hosts, secrets: self.secrets(object.get("secrets"), "actions.secrets"), can })
    }
}

impl Manifest {
    /// The tile's action with this name.
    pub fn action(&self, name: &str) -> Option<(&Actions, &Action)> {
        let actions = self.actions.as_ref()?;
        Some((actions, actions.can.get(name)?))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::tests::{read, right};
    use super::*;

    fn music() -> Value {
        json!({
            "command": " ./action.mjs --fast ", "hosts": ["api.example.com", "*.example.org"], "secrets": ["TOKEN", "CLIENT_ID"],
            "can": {
                "now": { "title": "See what is playing", "reads": true },
                "volume": { "title": "Change\nthe volume", "input": { "percent": "number", "device": "text" } },
            },
        })
    }

    fn actions(change: impl FnOnce(&mut Value)) -> Actions {
        let mut actions = music();
        change(&mut actions);
        right(json!({ "actions": actions })).actions.unwrap()
    }

    #[test]
    fn a_tile_says_what_its_buttons_do() {
        let music = actions(|_| {});
        assert_eq!(
            json!(music),
            json!({
                "command": "./action.mjs --fast", "hosts": ["api.example.com", "*.example.org"], "secrets": ["TOKEN", "CLIENT_ID"],
                "can": {
                    "now": { "title": "See what is playing", "reads": true },
                    "volume": { "title": "Change the volume", "input": { "percent": "number", "device": "text" } },
                },
            })
        );
        let tile = right(json!({ "actions": self::music() }));
        assert!(tile.action("volume").is_some_and(|(_, volume)| !volume.reads) && tile.action("off").is_none());
        assert_eq!(tile.secrets().count(), 2);
        assert_eq!(tile.for_others().actions, None);
    }

    #[test]
    fn what_is_not_right_is_left_out() {
        let says = |change: &dyn Fn(&mut Value)| {
            let mut actions = music();
            change(&mut actions);
            let (tile, said) = read(json!({ "actions": actions }));
            (tile.unwrap().actions.map(|actions| actions.can.len()), said)
        };
        type Change<'a> = &'a dyn Fn(&mut Value);
        let none: [(Change, &str); 7] = [
            (&|it| *it = json!("./action.mjs"), "actions must be {"),
            (&|it| it["command"] = json!(" "), "actions needs \"command\""),
            (&|it| it["hosts"] = json!([]), "actions.hosts must be a list of 1 to 20 host names"),
            (&|it| it["hosts"] = json!(["https://api.example.com"]), "actions.hosts must be"),
            (&|it| it["hosts"] = json!(["10.0.0.1"]), "actions.hosts must be"),
            (&|it| it["can"] = json!({}), "actions.can must name 1 to 20 actions"),
            (&|it| it["can"] = (0..21).map(|n| (format!("a{n}"), json!({ "title": "x" }))).collect(), "actions.can must name 1 to 20 actions"),
        ];
        for (change, why) in none {
            let (count, said) = says(change);
            assert!(count.is_none() && said.len() == 1 && said[0].starts_with(why) && said[0].ends_with("; the actions are left out"), "{said:?}");
        }
        let one: [(Change, &str); 6] = [
            (&|it| it["can"]["Loud"] = json!({ "title": "x" }), "\"Loud\" is not a name of an action"),
            (&|it| it["can"]["a"] = json!("x"), "actions.can.a must be {"),
            (&|it| it["can"]["a"] = json!({ "title": "" }), "actions.can.a needs \"title\""),
            (&|it| it["can"]["a"] = json!({ "title": "x", "reads": "yes" }), "actions.can.a.reads is true"),
            (&|it| it["can"]["a"] = json!({ "title": "x", "input": { "n": "integer" } }), "actions.can.a.input must name"),
            (&|it| it["can"]["a"] = json!({ "title": "x", "input": { "N": "number" } }), "actions.can.a.input must name"),
        ];
        for (change, why) in one {
            let (count, said) = says(change);
            assert!(count == Some(2) && said.len() == 1 && said[0].starts_with(why) && said[0].ends_with("; the action is left out"), "{said:?}");
        }
        for (more, why) in
            [(json!({ "project": "coach" }), "a tile of a project"), (json!({ "runsAt": "home", "refresh": { "command": "./r.py", "every": "1h" } }), "a tile whose script")]
        {
            let mut file = json!({ "actions": music() });
            file.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let (tile, said) = read(file);
            assert!(tile.unwrap().actions.is_none() && said.len() == 1 && said[0].starts_with(why), "{said:?}");
        }
    }

    #[test]
    fn an_action_takes_its_own_values_and_no_others() {
        let music = actions(|_| {});
        let takes = |name: &str, given: Value| music.can[name].takes(given.as_object().unwrap()).map(Value::Object);
        assert_eq!(takes("volume", json!({ "percent": 40, "device": "kitchen" })), Ok(json!({ "percent": 40, "device": "kitchen" })));
        assert_eq!(takes("volume", json!({ "percent": 40 })), Ok(json!({ "percent": 40, "device": null })));
        assert_eq!(takes("volume", json!({ "percent": "40" })), Err("percent (number) must be a finite number".into()));
        assert_eq!(takes("volume", json!({ "url": "x" })), Err("this action takes no \"url\": its input is percent, device".into()));
        assert_eq!(takes("now", json!({ "a": 1 })), Err("this action takes no \"a\": its input is nothing".into()));
    }

    #[test]
    fn a_yes_holds_until_the_tile_asks_for_more() {
        let agreed = actions(|_| {}).agreed();
        type Change<'a> = &'a dyn Fn(&mut Value);
        let same: [Change; 6] = [
            &|_| {},
            &|it| it["command"] = json!("./other.py"),
            &|it| it["hosts"] = json!(["*.example.org"]),
            &|it| it["secrets"] = json!(["CLIENT_ID"]),
            &|it| it["can"]["volume"] = json!({ "title": "Louder", "reads": true }),
            &|it| _ = it["can"].as_object_mut().unwrap().remove("now"),
        ];
        for change in same {
            assert!(agreed.covers(&actions(change)));
        }
        let more: [Change; 5] = [
            &|it| it["hosts"] = json!(["api.example.com", "*.example.org", "example.net"]),
            &|it| it["hosts"] = json!(["*.example.com"]),
            &|it| it["secrets"] = json!(["TOKEN", "OTHER"]),
            &|it| it["can"]["now"]["reads"] = json!(false),
            &|it| it["can"]["skip"] = json!({ "title": "Skip", "reads": true }),
        ];
        for change in more {
            assert!(!agreed.covers(&actions(change)));
        }
        let turned = actions(|it| (it["hosts"], it["secrets"]) = (json!(["*.example.org", "api.example.com"]), json!(["CLIENT_ID", "TOKEN"])));
        assert_eq!(turned.agreed().digest(), agreed.digest());
        assert_eq!(serde_json::from_value::<Agreed>(json!(agreed)).unwrap(), agreed);
    }

    #[test]
    fn only_what_was_agreed_to_is_run() {
        let agreed = actions(|_| {}).agreed();
        let acting = |name: &str, change: &dyn Fn(&mut Value)| {
            let mut file = json!({ "title": "A", "actions": music() });
            change(&mut file);
            Acting::of(file.as_object().unwrap(), name, &agreed, Path::new("/w/widgets/a"))
        };
        let volume = acting("volume", &|_| {}).unwrap().unwrap();
        assert_eq!((volume.script.program, volume.script.args, volume.script.secrets.len()), ("/w/widgets/a/action.mjs".into(), vec!["--fast".to_owned()], 2));
        assert!(volume.hosts.iter().any(|host| host.is_for("cdn.example.org")));
        assert_eq!(acting("off", &|_| {}), None);
        // Another action that is new does not hold up this one, which reaches nothing that is new.
        assert!(acting("volume", &|file| file["actions"]["can"]["skip"] = json!({ "title": "Skip" })).unwrap().is_ok());
        let refused = |name: &str, change: &dyn Fn(&mut Value)| acting(name, change).unwrap().unwrap_err();
        let is_more = |name: &str, change: &dyn Fn(&mut Value)| assert_eq!(refused(name, change).code, Failure::NotAgreed);
        is_more("skip", &|file| file["actions"]["can"]["skip"] = json!({ "title": "Skip" }));
        is_more("now", &|file| file["actions"]["can"]["now"]["reads"] = json!(false));
        is_more("now", &|file| file["actions"]["hosts"] = json!(["example.net"]));
        is_more("now", &|file| file["actions"]["secrets"] = json!(["OTHER"]));
        assert_eq!(refused("now", &|file| file["project"] = json!("coach")), Failure::NotStartable.with("a tile of a project has no actions yet"));
        assert_eq!(refused("now", &|file| file["actions"]["command"] = json!("/bin/sh")).message, "the actions script must be inside widgets/a/, such as ./actions.mjs");
        assert!(refused("now", &|file| file["actions"]["hosts"] = json!([])).message.starts_with("\"actions\".hosts must be a list"));
    }
}
