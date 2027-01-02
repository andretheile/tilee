//! The steps in which a person sets a tile up.

use schemars::JsonSchema;
use serde::{Serialize, Serializer};
use serde_json::Value;

use super::scripts::is_name;
use super::{Manifest, Reading};
use crate::text::{code_points, first_units, is_hidden, trim};

const STEPS_MAX: usize = 6;
const TITLE_MAX: usize = 80;
/// So many steps are read of a tile's contents.
const DONE_MAX: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetSetupStep")]
pub struct Step {
    pub id: String,
    pub title: String,
    pub does: Does,
}

/// What a step starts.
#[derive(Clone, Debug, PartialEq, Eq, JsonSchema)]
#[schemars(inline, with = "String")]
pub enum Does {
    /// The tile's connect script.
    Connect,
    /// One of its jobs, by name.
    Job(String),
    /// The field of one of its secrets.
    Secret(String),
    /// The settings of the project that the tile wraps.
    Settings,
    /// Having another program send to the tile's push address, for its refresh script.
    Receive,
}

impl Does {
    fn read(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "connect" => Some(Self::Connect),
            "settings" => Some(Self::Settings),
            "receive" => Some(Self::Receive),
            does => {
                let (what, name) = does.split_once(':').filter(|(_, name)| !name.is_empty())?;
                match what {
                    "job" => Some(Self::Job(name.to_owned())),
                    "secret" => Some(Self::Secret(name.to_owned())),
                    _ => None,
                }
            }
        }
    }

    /// Why a tile that says this has no such thing.
    fn missing(&self, tile: &Manifest) -> Option<String> {
        match self {
            Self::Connect if tile.connect.is_none() => Some("is \"connect\", but widget.json declares no connect script".into()),
            Self::Job(job) if !tile.jobs.contains_key(job) => Some(format!("names the job \"{}\", which widget.json does not declare", first_units(job, 40))),
            Self::Receive if tile.refresh.as_ref().is_none_or(|refresh| refresh.receives.is_none()) => {
                Some("is \"receive\", but widget.json has no refresh script that receives something (\"refresh.receives\")".into())
            }
            Self::Settings if tile.project.is_none() => Some("is \"settings\", but widget.json names no project (the settings are those of the project it names)".into()),
            Self::Secret(name) if !tile.secrets().any(|secret| **secret == **name) => {
                Some(format!("names the secret {}, which no script of widget.json declares", first_units(name, 64)))
            }
            _ => None,
        }
    }
}

impl Serialize for Does {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Connect => serializer.serialize_str("connect"),
            Self::Job(name) => serializer.collect_str(&format_args!("job:{name}")),
            Self::Secret(name) => serializer.collect_str(&format_args!("secret:{name}")),
            Self::Settings => serializer.serialize_str("settings"),
            Self::Receive => serializer.serialize_str("receive"),
        }
    }
}

impl Manifest {
    /// The steps that the tile's contents do not say are done. Its scripts say it there with `"setup": { "<id>": true }`,
    /// and any other form of that says nothing. Whether settings are done is never the tile's to say.
    pub fn open_steps(&self, contents: &Value) -> Vec<&Step> {
        let done = contents.get("setup").and_then(Value::as_object);
        let done = done.filter(|done| done.len() <= DONE_MAX && done.iter().all(|(id, is)| is_id(id) && *is == Value::Bool(true)));
        self.setup.iter().filter(|step| step.does == Does::Settings || !done.is_some_and(|done| done.contains_key(&step.id))).collect()
    }
}

/// A step's id.
pub(super) fn is_id(id: &str) -> bool {
    is_name(id, 24, b'-')
}

impl Reading<'_> {
    /// One step that is not right leaves all of them out, so that nobody sees them out of their order.
    pub(super) fn setup(&mut self, value: &Value, tile: &Manifest) -> Vec<Step> {
        self.steps(value, tile).map_err(|why| self.error(format!("{why}; setup is left out"))).unwrap_or_default()
    }

    fn steps(&mut self, value: &Value, tile: &Manifest) -> Result<Vec<Step>, String> {
        let list = value.as_array().filter(|list| !list.is_empty());
        let list = list.ok_or("setup must be a list of steps, such as [{ \"id\": \"signin\", \"title\": \"Sign in to Example\", \"does\": \"connect\" }]")?;
        if list.len() > STEPS_MAX {
            return Err(format!("setup may name at most {STEPS_MAX} steps"));
        }
        let mut steps: Vec<Step> = Vec::new();
        for (at, step) in list.iter().enumerate() {
            let part = format!("setup[{at}]");
            let object = step.as_object().ok_or_else(|| format!("{part} must be {{ \"id\", \"title\", \"does\" }}"))?;
            self.unknown_fields(&part, object, &["id", "title", "does"]);
            let text = |name: &str| object.get(name).and_then(Value::as_str);
            let id = text("id")
                .filter(|id| is_id(id))
                .ok_or_else(|| format!("{part}.id must be a short lower-case name: letters, digits and -, starting with a letter, at most 24 characters"))?;
            if steps.iter().any(|step| step.id == id) {
                return Err(format!("{part}.id \"{id}\" is named twice"));
            }
            let title = text("title").map(trim).filter(|title| !title.is_empty() && code_points(title) <= TITLE_MAX && !title.contains(is_hidden));
            let title = title.ok_or_else(|| format!("{part}.title must be plain text of 1 to {TITLE_MAX} characters, without hidden characters"))?;
            let does = object.get("does").and_then(Does::read);
            let does = does.ok_or_else(|| format!("{part}.does must be \"connect\", \"job:<name>\", \"secret:<NAME>\", \"settings\" or \"receive\""))?;
            if let Some(why) = does.missing(tile) {
                return Err(format!("{part}.does {why}"));
            }
            steps.push(Step { id: id.to_owned(), title: title.to_owned(), does });
        }
        Ok(steps)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{read, right};
    use super::*;
    use serde_json::{Map, json};

    fn tile(setup: Value) -> Value {
        json!({
            "setup": setup, "project": "shop", "connect": { "command": "./c.mjs", "secrets": ["PASSWORD"] }, "refresh": { "command": "./r.mjs", "every": "1h", "secrets": ["KEY"], "receives": "json" },
            "jobs": { "import": { "command": "./i.mjs", "title": "Import", "secrets": ["TOKEN"] } },
        })
    }

    #[test]
    fn a_step_starts_something_that_the_tile_has() {
        let steps = ["connect", "job:import", "secret:KEY", "secret:TOKEN", "settings", "receive"];
        let setup: Vec<_> = steps.iter().enumerate().map(|(at, does)| json!({ "id": format!("s{at}"), "title": "Do it", "does": does })).collect();
        let read = right(tile(json!(setup)));
        assert_eq!(json!(read.setup), json!(setup));
        assert_eq!(read.setup[1].does, Does::Job("import".into()));
    }

    #[test]
    fn one_wrong_step_leaves_all_of_them_out() {
        let ok = json!({ "id": "a", "title": "Sign in", "does": "connect" });
        let with = |field: &str, value: Value| {
            let mut step = json!({ "id": "b", "title": "Do it", "does": "connect" });
            step[field] = value;
            json!([ok, step])
        };
        let wrong = [
            (json!([]), "setup must be a list of steps, such as [{ \"id\": \"signin\", \"title\": \"Sign in to Example\", \"does\": \"connect\" }]"),
            (json!(vec![ok.clone(); 7]), "setup may name at most 6 steps"),
            (json!([ok, 5]), "setup[1] must be { \"id\", \"title\", \"does\" }"),
            (with("id", json!("B")), "setup[1].id must be a short lower-case name: letters, digits and -, starting with a letter, at most 24 characters"),
            (with("id", json!("a")), "setup[1].id \"a\" is named twice"),
            (with("title", json!("a\u{200b}b")), "setup[1].title must be plain text of 1 to 80 characters, without hidden characters"),
            (with("does", json!("job:")), "setup[1].does must be \"connect\", \"job:<name>\", \"secret:<NAME>\", \"settings\" or \"receive\""),
            (with("does", json!("job:constructor")), "setup[1].does names the job \"constructor\", which widget.json does not declare"),
            (with("does", json!("secret:OTHER")), "setup[1].does names the secret OTHER, which no script of widget.json declares"),
        ];
        for (setup, why) in wrong {
            let (manifest, said) = read(tile(setup));
            assert_eq!((manifest.unwrap().setup, said), (vec![], vec![format!("{why}; setup is left out")]));
        }
        for does in ["connect", "settings", "receive"] {
            let (_, said) = read(json!({ "setup": [{ "id": "a", "title": "x", "does": does }] }));
            assert!(said[0].starts_with(&format!("setup[0].does is \"{does}\", but widget.json ")), "{said:?}");
        }
    }

    #[test]
    fn a_step_is_open_until_the_contents_say_that_it_is_done() {
        let setup = [("signin", "connect"), ("import", "job:import"), ("set", "settings")].map(|(id, does)| json!({ "id": id, "title": "Do it", "does": does }));
        let tile = right(tile(json!(setup)));
        let open = |contents: Value| tile.open_steps(&contents).into_iter().map(|step| step.id.clone()).collect::<Vec<_>>();
        assert_eq!(open(json!({ "setup": { "signin": true, "set": true, "old-step": true }, "days": [] })), ["import", "set"]);
        let many: Map<_, _> = (0..51).map(|at| (format!("s{at}"), json!(true))).chain([("signin".into(), json!(true))]).collect();
        for nothing in [
            json!(null),
            json!([]),
            json!({ "setup": ["signin"] }),
            json!({ "setup": { "signin": true, "import": 1 } }),
            json!({ "setup": { "signin": true, "Bad": true } }),
            json!({ "setup": many }),
        ] {
            assert_eq!(open(nothing), ["signin", "import", "set"]);
        }
    }
}
