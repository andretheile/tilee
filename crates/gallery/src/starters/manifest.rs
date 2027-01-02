//! `starter.json`, and the `widget.json` that a tile gets from it.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use tilee_rules::Language;
use tilee_rules::manifest::Opens;
use tilee_rules::secrets::SecretName;

use super::is_words;

/// The scripts that a starter may have, by what they do; each is a file of that name beside the page.
const REFRESH: &str = "refresh";
const CONNECT: &str = "connect";

/// What a starter is. That the values of a tile's own fields are right is a tile's rule: its `widget.json` is
/// checked like any other.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Manifest {
    pub version: u32,
    /// The starter whose page and strings it has, where it has none of its own.
    pub page: Option<String>,
    size: Size,
    opens: Option<Opens>,
    data_version: u32,
    /// What the assistant can put into the tile from a file or a picture; in English only.
    takes: Option<String>,
    pub tags: Vec<String>,
    refresh: Option<Refresh>,
    connect: Option<Connect>,
    #[serde(default)]
    setup: Vec<Step>,
    /// Whether it is made to know its people. It switches nothing on.
    #[serde(default)]
    people: bool,
    en: Words,
    de: Words,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Size {
    w: u32,
    h: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Refresh {
    command: String,
    every: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    secrets: Vec<SecretName>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connect {
    command: String,
    #[serde(default)]
    secrets: Vec<SecretName>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    id: String,
    does: String,
}

/// A tile's words in one language.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Words {
    pub title: String,
    pub description: String,
    /// The title of the button that runs the connect script.
    #[serde(skip_serializing_if = "Option::is_none")]
    connect: Option<String>,
    /// The title of each step of `setup`.
    #[serde(default, skip_serializing_if = "IndexMap::is_empty")]
    steps: IndexMap<String, String>,
}

/// A tile's `widget.json`. The words that stand on their own are read where no language is at hand.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Widget<'a> {
    version: u32,
    title: &'a str,
    description: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    takes: Option<&'a str>,
    size: Size,
    #[serde(skip_serializing_if = "Option::is_none")]
    opens: Option<Opens>,
    data_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh: Option<&'a Refresh>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connect: Option<WidgetConnect<'a>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    setup: Vec<WidgetStep<'a>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    people: bool,
    en: &'a Words,
    de: &'a Words,
    from: Origin<'a>,
}

#[derive(Serialize)]
struct WidgetConnect<'a> {
    command: &'a str,
    title: &'a str,
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    secrets: &'a [SecretName],
}

#[derive(Serialize)]
struct WidgetStep<'a> {
    id: &'a str,
    title: &'a str,
    does: &'a str,
}

/// Where a tile was taken from.
#[derive(Serialize)]
struct Origin<'a> {
    entry: &'a str,
    version: u32,
    by: &'a str,
}

impl Manifest {
    pub fn read(json: &str) -> Result<Self, String> {
        let mut manifest: Self = serde_json::from_str(json).map_err(|error| format!("starter.json: {error}"))?;
        manifest.check().map_err(|fault| format!("starter.json: {fault}"))?;
        let steps = &manifest.setup;
        for words in [&mut manifest.en, &mut manifest.de] {
            words.steps.sort_by_cached_key(|id, _| steps.iter().position(|step| step.id == *id));
        }
        Ok(manifest)
    }

    fn check(&self) -> Result<(), String> {
        if !(1..=1_000_000).contains(&self.version) {
            return Err("\"version\" must be a whole number from 1".into());
        }
        if self.tags.is_empty() || self.tags.len() > 12 || !self.tags.iter().all(|tag| is_words(tag) && !tag.starts_with('-') && tag.len() <= 30) {
            return Err("\"tags\" must be 1 to 12 words of lowercase letters, digits and hyphens".into());
        }
        for (kind, command) in [(REFRESH, self.refresh.as_ref().map(|refresh| &refresh.command)), (CONNECT, self.connect.as_ref().map(|connect| &connect.command))] {
            if command.is_some_and(|command| script(kind, command).is_none()) {
                return Err(format!("the command of \"{kind}\" must be \"./{kind}.<ext>\""));
            }
        }
        for language in Language::ALL {
            let words = self.words(language);
            if words.connect.is_some() != self.connect.is_some() {
                return Err(format!("\"{language}\".connect, the title of the connect button, must be there with a connect script and only then"));
            }
            if words.steps.len() != self.setup.len() || !self.setup.iter().all(|step| words.steps.contains_key(&step.id)) {
                return Err(format!("\"{language}\".steps must give a title to each step of \"setup\" and nothing else"));
            }
        }
        Ok(())
    }

    pub fn words(&self, language: Language) -> &Words {
        match language {
            Language::En => &self.en,
            Language::De => &self.de,
        }
    }

    /// The files of its scripts.
    pub fn scripts(&self) -> impl Iterator<Item = &str> {
        let refresh = self.refresh.as_ref().and_then(|refresh| script(REFRESH, &refresh.command));
        let connect = self.connect.as_ref().and_then(|connect| script(CONNECT, &connect.command));
        refresh.into_iter().chain(connect)
    }

    /// The `widget.json` of a tile that is taken from it: `entry` is the starter's id, and `product` whom it is by.
    pub fn widget_json(&self, entry: &str, product: &str) -> String {
        let widget = Widget {
            version: 1,
            title: &self.en.title,
            description: &self.en.description,
            takes: self.takes.as_deref(),
            size: self.size,
            opens: self.opens,
            data_version: self.data_version,
            refresh: self.refresh.as_ref(),
            connect: self.connect.as_ref().map(|connect| WidgetConnect {
                command: &connect.command,
                title: self.en.connect.as_deref().unwrap_or_default(),
                secrets: &connect.secrets,
            }),
            setup: self.setup.iter().map(|step| WidgetStep { id: &step.id, title: &self.en.steps[&step.id], does: &step.does }).collect(),
            people: self.people,
            en: &self.en,
            de: &self.de,
            from: Origin { entry, version: self.version, by: product },
        };
        format!("{}\n", serde_json::to_string_pretty(&widget).expect("its keys are texts"))
    }
}

/// The file of a script's command, `./<kind>.<ext>`.
fn script<'a>(kind: &str, command: &'a str) -> Option<&'a str> {
    let file = command.strip_prefix("./")?;
    let ending = file.strip_prefix(kind)?.strip_prefix('.')?;
    ((1..=8).contains(&ending.len()) && ending.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9'))).then_some(file)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn budget() -> Value {
        json!({
            "version": 3, "size": { "w": 4, "h": 3 }, "dataVersion": 2, "tags": ["money"],
            "en": { "title": "Budget", "description": "Money left this month" },
            "de": { "title": "Budget", "description": "Was diesen Monat übrig ist" }
        })
    }

    fn with(change: impl FnOnce(&mut Value)) -> Result<Manifest, String> {
        let mut manifest = budget();
        change(&mut manifest);
        Manifest::read(&manifest.to_string())
    }

    #[test]
    fn a_tile_gets_the_words_of_both_languages() {
        let widget = with(|_| ()).unwrap().widget_json("st_budget", "Example");
        assert_eq!(
            widget,
            r#"{
  "version": 1,
  "title": "Budget",
  "description": "Money left this month",
  "size": {
    "w": 4,
    "h": 3
  },
  "dataVersion": 2,
  "en": {
    "title": "Budget",
    "description": "Money left this month"
  },
  "de": {
    "title": "Budget",
    "description": "Was diesen Monat übrig ist"
  },
  "from": {
    "entry": "st_budget",
    "version": 3,
    "by": "Example"
  }
}
"#
        );
    }

    #[test]
    fn a_tile_gets_the_scripts_with_their_secrets_and_the_steps_to_set_it_up() {
        let manifest = with(|starter| {
            starter["people"] = true.into();
            starter["opens"] = "wide".into();
            starter["takes"] = "A receipt".into();
            starter["refresh"] = json!({ "command": "./refresh.mjs", "every": "30m", "secrets": ["FEED_ADDRESS"] });
            starter["connect"] = json!({ "command": "./connect.mjs" });
            starter["setup"] = json!([{ "id": "add", "does": "connect" }, { "id": "key", "does": "secret:FEED_ADDRESS" }]);
            starter["en"] = json!({ "title": "Budget", "description": "x", "connect": "Add a feed", "steps": { "key": "The key", "add": "Add your feed" } });
            starter["de"] = json!({ "title": "Budget", "description": "x", "connect": "Feed hinzufügen", "steps": { "add": "Deinen Feed hinzufügen", "key": "Der Schlüssel" } });
        })
        .unwrap();
        assert_eq!(manifest.scripts().collect::<Vec<_>>(), ["refresh.mjs", "connect.mjs"]);
        let widget = manifest.widget_json("st_budget", "Example");
        let read: Value = serde_json::from_str(&widget).unwrap();
        assert_eq!(read["takes"], "A receipt");
        assert_eq!((&read["people"], &read["opens"]), (&json!(true), &json!("wide")));
        assert_eq!(read["refresh"], json!({ "command": "./refresh.mjs", "every": "30m", "secrets": ["FEED_ADDRESS"] }));
        assert_eq!(read["connect"], json!({ "command": "./connect.mjs", "title": "Add a feed" }));
        assert_eq!(read["setup"], json!([{ "id": "add", "title": "Add your feed", "does": "connect" }, { "id": "key", "title": "The key", "does": "secret:FEED_ADDRESS" }]));
        assert_eq!(read["de"]["connect"], "Feed hinzufügen");
        assert_eq!(read["en"]["steps"].to_string(), r#"{"add":"Add your feed","key":"The key"}"#);
    }

    #[test]
    fn a_wrong_value_or_an_unknown_field_is_refused() {
        type Change = fn(&mut Value);
        let refused: [(Change, &str); 13] = [
            (|starter| starter["version"] = 0.into(), "\"version\""),
            (|starter| starter["size"] = json!({ "w": 3 }), "missing field `h`"),
            (|starter| starter["tags"] = json!([]), "\"tags\""),
            (|starter| starter["tags"] = json!(["Money!"]), "\"tags\""),
            (|starter| starter["colour"] = "red".into(), "unknown field `colour`"),
            (|starter| starter["refresh"] = json!({ "command": "refresh.mjs", "every": "1h" }), "\"./refresh.<ext>\""),
            (|starter| starter["refresh"] = json!({ "command": "./calendar.mjs", "every": "1h" }), "\"./refresh.<ext>\""),
            (|starter| starter["refresh"] = json!({ "command": "./refresh.mjs", "every": "1h", "secrets": ["lower"] }), "capital letters"),
            (|starter| starter["connect"] = json!({ "command": "./refresh.mjs" }), "\"./connect.<ext>\""),
            (|starter| starter["connect"] = json!({ "command": "./connect.mjs" }), "\"en\".connect"),
            (|starter| starter["de"]["connect"] = "Verbinden".into(), "\"de\".connect"),
            (|starter| starter["setup"] = json!([{ "id": "add", "does": "connect" }]), "\"en\".steps"),
            (|starter| starter["en"]["steps"] = json!({ "add": "Add" }), "\"en\".steps"),
        ];
        for (change, fault) in refused {
            let told = with(change).err().unwrap_or_default();
            assert!(told.starts_with("starter.json: ") && told.contains(fault), "{fault}: {told}");
        }
    }
}
