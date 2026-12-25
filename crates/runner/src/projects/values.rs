//! What the person set of the projects' settings.
//!
//! The hub sends all of it with every change. The runner keeps a copy, so that a script starts with the person's values
//! also while the hub is away. No value is ever logged.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tilee_log::Log;
use tilee_rules::projects::Name;
use tilee_rules::projects::contract::{FromAccount, Setting, SettingName, Settings};
use tilee_rules::said::Sentence;

use crate::own_file::OwnFile;
use crate::said::say;

pub type Set = BTreeMap<SettingName, String>;

/// As the hub sends them.
#[derive(Deserialize)]
pub struct Sent {
    version: u64,
    projects: Vec<One>,
}

#[derive(Deserialize)]
struct One {
    name: Name,
    values: Set,
}

pub struct Values {
    kept: Kept,
    file: OwnFile<Kept>,
    log: Log,
}

#[derive(Default, PartialEq, Serialize, Deserialize)]
struct Kept {
    /// The hub's number of it.
    version: u64,
    projects: BTreeMap<Name, Set>,
}

impl Values {
    pub fn open(file: PathBuf, log: Log) -> io::Result<Self> {
        let (file, kept) = OwnFile::open(file, &log)?;
        Ok(Self { kept: kept.ok().flatten().unwrap_or_default(), file, log })
    }

    /// The hub's word is the last one, also when its number is lower: the hub may have been restored.
    pub fn are(&mut self, Sent { version, projects }: Sent) {
        let projects: BTreeMap<_, _> = projects.into_iter().map(|One { name, values }| (name, values)).collect();
        let (names, count) = (projects.keys().map(|name| &**name).collect::<Vec<_>>().join(","), projects.values().map(Set::len).sum::<usize>());
        self.log.info("projects.settings", &[("version", &version), ("projects", &names), ("values", &count)]);
        self.change(Kept { version, projects });
    }

    /// Those of the projects that are no more go too.
    pub fn keep_only(&mut self, is_there: impl Fn(&Name) -> bool) {
        let projects = self.kept.projects.iter().filter(|(name, _)| is_there(name)).map(|(name, set)| (name.clone(), set.clone())).collect();
        self.change(Kept { version: self.kept.version, projects });
    }

    pub fn of(&self, project: &Name) -> Option<&Set> {
        self.kept.projects.get(project)
    }

    fn change(&mut self, next: Kept) {
        if next == self.kept {
            return;
        }
        self.kept = next;
        if let Err(error) = self.file.write(&self.kept) {
            self.log.warn("projects.settings-not-kept", &[("error", &error)]);
        }
    }
}

/// What the programs of a project get of its settings, or why they do not start: it needs one that nobody set. `leaves_out`
/// says which names they get from elsewhere, such as a secret's.
pub fn for_programs(
    project: &Name,
    settings: &Settings,
    set: Option<&Set>,
    account: FromAccount<'_>,
    leaves_out: impl Fn(&str) -> bool,
) -> Result<BTreeMap<String, String>, Sentence> {
    let own = |setting: &Setting| set.and_then(|set| set.get(&*setting.name)).map(String::as_str);
    let mut env = BTreeMap::new();
    let mut missing = Vec::new();
    for setting in settings.all.iter().filter(|setting| !leaves_out(&setting.name)) {
        let value = setting.given(own(setting), account).value;
        if !value.is_empty() {
            env.insert(setting.name.to_string(), value);
        } else if setting.is_required() {
            missing.push(setting.label.as_ref().map_or(&*setting.name, |label| label.english()));
        }
    }
    if let Some(switch) = settings.no_dotenv_env.as_ref().filter(|switch| !leaves_out(switch)) {
        env.insert(switch.to_string(), "1".to_owned());
    }
    let (names, project) = (missing.join(", "), &**project);
    match missing.len() {
        0 => Ok(env),
        1 => Err(say!("project.setting_missing_one", project = project, names = names)),
        _ => Err(say!("project.setting_missing_many", project = project, names = names)),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tilee_rules::Language;

    use super::*;

    #[test]
    fn a_program_gets_what_the_person_set_and_else_what_the_package_says() {
        let settings: Settings = serde_json::from_value(json!({ "no_dotenv_env": "COACH_NO_DOTENV", "optional": [
            { "env": "COACH_NAME", "type": "text", "label": { "en": "Your name", "de": "Dein Name" } },
            { "env": "COACH_DAYS", "type": "number", "min": 1, "max": 7, "default": "5" },
            { "env": "COACH_ZONE", "type": "time_zone" },
            { "env": "COACH_LANGUAGE", "type": "language" },
            { "env": "COACH_KEY", "type": "text", "default": "none" },
            { "env": "COACH_NOTE", "type": "text", "default": "" },
        ] }))
        .unwrap();
        let account = FromAccount { time_zone: "Europe/Berlin", language: Language::De };
        let with = |values: serde_json::Value| {
            let set: Set = serde_json::from_value(values).unwrap();
            for_programs(&"coach".try_into().unwrap(), &settings, Some(&set), account, |name| name == "COACH_KEY")
        };
        let env = json!({ "COACH_DAYS": "5", "COACH_LANGUAGE": "de", "COACH_NAME": "Kai", "COACH_NO_DOTENV": "1", "COACH_ZONE": "Europe/Berlin" });
        // What does not fit the package any more is as if it were not set, and the account's are never the project's.
        assert_eq!(json!(with(json!({ "COACH_NAME": "Kai", "COACH_DAYS": "12", "COACH_ZONE": "UTC", "COACH_KEY": "mine", "GONE": "x" })).unwrap()), env);
        assert_eq!(with(json!({ "COACH_DAYS": "3" })).unwrap_err().text, "the project coach's setting Your name is not set (Settings, Projects)");
    }

    #[test]
    fn the_hubs_word_is_the_last_one_and_is_kept() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("projects-settings.json");
        let open = || Values::open(file.clone(), Log::new(Box::new(drop))).unwrap();
        let sent =
            |version, name: &str| serde_json::from_value(json!({ "id": "t", "version": version, "projects": [{ "name": name, "values": { "COACH_NAME": "Kai" } }] })).unwrap();
        let coach = "coach".try_into().unwrap();
        open().are(sent(7, "coach"));
        assert_eq!(open().of(&coach).unwrap()["COACH_NAME"], "Kai");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\n  \"version\": 7,\n  \"projects\": {\n    \"coach\": {\n      \"COACH_NAME\": \"Kai\"\n    }\n  }\n}\n");
        open().are(sent(3, "other"));
        assert!(open().of(&coach).is_none());
        open().keep_only(|_| false);
        assert!(open().of(&"other".try_into().unwrap()).is_none());
    }
}
