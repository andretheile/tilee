//! Which project has which room, and what is known of it there, as the runner keeps it from one start to the next.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use tilee_log::Log;
use tilee_rules::hash::Sha256;
use tilee_rules::projects::Name;
use tilee_rules::projects::contract::Contract;
use tilee_workspace::projects::Kind;

use crate::own_file::{OwnFile, VersionOne};
use crate::users::Slot;

/// What is known of a project in its room.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Held {
    pub slot: Slot,
    /// The environment that it is to have. A repository has none before the builder has one built.
    #[serde(default)]
    pub env: Option<Kind>,
    /// Its commands that an assistant may call, by their names in the environment's `bin`.
    #[serde(default, skip_serializing_if = "Vec::is_empty", serialize_with = "with_their_paths", deserialize_with = "by_their_paths")]
    pub commands: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "read_as_ever")]
    pub contract: Option<Reading>,
}

impl Held {
    pub fn new(slot: Slot) -> Self {
        Self { slot, env: None, commands: Vec::new(), contract: None }
    }
}

/// What the main package says of itself, at the version that a lock names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Reading {
    pub lock: Sha256,
    #[serde(flatten)]
    pub contract: Contract,
    /// What was left out of its settings, and why.
    #[serde(rename = "settingsNotes", default)]
    pub notes: Vec<String>,
}

/// A command, and where it is in the room.
#[derive(Serialize, Deserialize)]
struct Written {
    name: String,
    path: String,
}

fn path_of(name: &str) -> String {
    format!("env/bin/{name}")
}

fn with_their_paths<S: Serializer>(commands: &[String], serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(commands.iter().map(|name| Written { name: name.clone(), path: path_of(name) }))
}

fn by_their_paths<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let written = Vec::<Written>::deserialize(deserializer)?;
    Ok(written.into_iter().filter(|Written { name, path }| *path == path_of(name)).map(|written| written.name).collect())
}

/// Nothing for one that this version of the rules reads as something else. It is read from the package again then.
fn read_as_ever<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Reading>, D::Error> {
    let written = Value::deserialize(deserializer)?;
    let read = Reading::deserialize(&written).ok();
    Ok(read.filter(|read| serde_json::to_value(read).is_ok_and(|again| again == written)))
}

pub struct Slots {
    kept: Kept,
    file: OwnFile<Kept>,
    log: Log,
}

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    version: VersionOne,
    slots: BTreeMap<Name, Held>,
}

impl Slots {
    pub fn open(file: PathBuf, log: Log) -> io::Result<Self> {
        let (file, kept) = OwnFile::open(file, &log)?;
        Ok(Self { kept: kept.ok().flatten().unwrap_or_default(), file, log })
    }

    pub fn get(&self, project: &str) -> Option<&Held> {
        self.kept.slots.get(project)
    }

    pub fn all(&self) -> &BTreeMap<Name, Held> {
        &self.kept.slots
    }

    pub fn project_in(&self, slot: Slot) -> Option<&Name> {
        self.kept.slots.iter().find(|(_, held)| held.slot == slot).map(|(name, _)| name)
    }

    pub fn put(&mut self, project: Name, held: Held) {
        self.kept.slots.insert(project, held);
        self.write();
    }

    pub fn remove(&mut self, project: &Name) {
        self.kept.slots.remove(project);
        self.write();
    }

    fn write(&self) {
        if let Err(error) = self.file.write(&self.kept) {
            self.log.warn("projects.state-not-kept", &[("error", &error)]);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_todays_runner_kept_is_read_and_written_as_it_was() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("projects-slots.json");
        let contract = |settings: Value| json!({ "lock": "a".repeat(64), "found": true, "problem": null, "settings": settings, "settingsProblem": null, "settingsNotes": ["a note"], "commands": null, "commandsProblem": null });
        let setting = json!({ "optional": [{ "env": "COACH_NAME", "type": "text", "max_length": 40, "default": "Kai" }] });
        let kept = json!({ "version": 1, "slots": {
            "coach": { "slot": 2, "env": "python", "commands": [{ "name": "coach", "path": "env/bin/coach" }], "contract": contract(setting) },
            "own": { "slot": 1, "env": null },
        } });
        std::fs::write(&file, kept.to_string()).unwrap();
        let log = Log::new(Box::new(drop));
        let mut slots = Slots::open(file.clone(), log.clone()).unwrap();
        let coach = slots.get("coach").unwrap().clone();
        assert_eq!((coach.slot.number(), coach.env, &*coach.commands), (2, Some(Kind::Python), &["coach".to_owned()][..]));
        assert_eq!(slots.project_in(coach.slot).map(|name| &**name), Some("coach"));
        slots.put("coach".try_into().unwrap(), coach);
        assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap(), kept);

        // A contract that the rules refuse now, and a command of Node's, which nobody can call.
        let mut other = kept;
        other["slots"]["coach"]["contract"] = contract(json!({ "optional": [{ "env": "PATH", "type": "text" }] }));
        other["slots"]["coach"]["commands"][0]["path"] = "repo/cli.js".into();
        std::fs::write(&file, other.to_string()).unwrap();
        let slots = Slots::open(file, log).unwrap();
        let coach = slots.get("coach").unwrap();
        assert_eq!((&coach.contract, coach.commands.len(), coach.env), (&None, 0, Some(Kind::Python)));
    }
}
