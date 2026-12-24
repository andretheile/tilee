//! What the package of a project says of itself in its contract, the `contract.toml` in its wheel: which values a person
//! may set for it, and which of its commands the person's assistant may run.
//!
//! The words are a stranger's. The project's own user reads the file into a [`Contract`], and whoever takes one from
//! them, the runner and then the hub, reads it by the same rules again: a runner may be a stranger's software too.
//! What breaks a rule is not in a contract, only the reason is, and that quotes nothing that could hide in a text.

mod commands;
mod settings;
#[cfg(test)]
mod tests;

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::json;
use crate::text::{first_units, is_hidden};
use commands::Rest;

pub use commands::{Command, Commands};
pub use settings::{Choice, FromAccount, Given, Kind, NoSettingName, Origin, Setting, SettingName, Settings, Words};

/// The contract of a project's main package, as it is at the version that the project's lock names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(from = "Written", into = "Written")]
pub enum Contract {
    /// The package has none. It works as every other does, and declares nothing.
    Missing,
    /// It has a file that cannot be read as one, and why.
    Unreadable(String),
    Read {
        settings: Section<Settings>,
        commands: Section<Commands>,
    },
}

/// A part of a contract. None: the package does not have it. An error says which rule it breaks, and counts as none; the
/// other parts stand.
pub type Section<T> = Result<Option<T>, String>;

impl Contract {
    /// Reads a `contract.toml`, its values as JSON has them, beside the main package's own programs. For whoever builds
    /// with the package it also says what was left out of the settings, and why.
    pub fn read(document: &Value, scripts: &[String]) -> (Self, Vec<String>) {
        let at = |table: &str, field: &str| document.get(table)?.get(field).filter(|value| !value.is_null());
        // The contract's other variables, of which no setting may have the name, each with its place.
        let mut others = HashMap::new();
        for (table, field) in [("secrets", "env"), ("database", "env"), ("database", "schema_env"), ("disk", "token_dir_env"), ("disk", "data_dir_env")] {
            for name in at(table, field).map(strings).unwrap_or_default() {
                others.entry(name).or_insert_with(|| format!("[{table}].{field}"));
            }
        }
        let (settings, notes) = match document.get("settings").map(|settings| Settings::read(settings, &others)).transpose() {
            Ok(Some((settings, notes))) => (Ok(Some(settings)), notes),
            Ok(None) => (Ok(None), Vec::new()),
            Err(why) => (Err(sentence(&why)), Vec::new()),
        };
        let commands = document.get("assistant").map(|assistant| {
            let list = |table, field| at(table, field).filter(|value| value.is_array()).map(strings);
            let forbidden = [("database", "migrate"), ("commands", "login_start"), ("commands", "login_code"), ("commands", "sync_once"), ("commands", "backfill")];
            let forbidden = forbidden.into_iter().filter_map(|(table, field)| Some((format!("[{table}].{field}"), list(table, field)?))).collect();
            Commands::read(assistant, at("commands", "exit_codes"), Rest { scripts: scripts.to_vec(), tables: list("database", "tables").unwrap_or_default(), forbidden })
        });
        (Self::Read { settings, commands: commands.transpose().map_err(|why| sentence(&why)) }, notes)
    }

    /// The settings that count, or why there are none though the package has a contract.
    pub fn settings(&self) -> Result<Option<&Settings>, &str> {
        match self {
            Self::Missing => Ok(None),
            Self::Unreadable(why) => Err(why),
            Self::Read { settings, .. } => settings.as_ref().map(Option::as_ref).map_err(String::as_str),
        }
    }

    /// The commands that count, or why there are none though the package has a contract.
    pub fn commands(&self) -> Result<Option<&Commands>, &str> {
        match self {
            Self::Missing => Ok(None),
            Self::Unreadable(why) => Err(why),
            Self::Read { commands, .. } => commands.as_ref().map(Option::as_ref).map_err(String::as_str),
        }
    }
}

/// A contract as a runner reports it, and as the runner and the hub keep it.
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Written {
    found: bool,
    problem: Option<String>,
    settings: Value,
    settings_problem: Option<String>,
    commands: Value,
    commands_problem: Option<String>,
}

impl From<Written> for Contract {
    fn from(written: Written) -> Self {
        fn section<T: TryFrom<Value, Error = String>>(section: Value, problem: Option<String>, what: &str) -> Section<T> {
            if section.is_null() {
                return problem.map_or(Ok(None), |why| Err(sentence(&why)));
            }
            T::try_from(section).map(Some).map_err(|why| sentence(&format!("the workspace sent {what} the rules refuse: {why}")))
        }
        if !written.found {
            return Self::Missing;
        }
        if let Some(why) = written.problem {
            return Self::Unreadable(sentence(&why));
        }
        Self::Read { settings: section(written.settings, written.settings_problem, "settings"), commands: section(written.commands, written.commands_problem, "commands") }
    }
}

impl From<Contract> for Written {
    fn from(contract: Contract) -> Self {
        fn section<T: Serialize>(section: Section<T>) -> (Value, Option<String>) {
            match section {
                Ok(section) => (serde_json::to_value(section).unwrap_or_default(), None),
                Err(why) => (Value::Null, Some(why)),
            }
        }
        match contract {
            Contract::Missing => Self::default(),
            Contract::Unreadable(why) => Self { found: true, problem: Some(why), ..Self::default() },
            Contract::Read { settings, commands } => {
                let ((settings, settings_problem), (commands, commands_problem)) = (section(settings), section(commands));
                Self { found: true, problem: None, settings, settings_problem, commands, commands_problem }
            }
        }
    }
}

/// A reason with what may be kept of it: one that quotes a long list is cut, and nothing hides in it.
fn sentence(why: &str) -> String {
    const MAX: usize = 300;
    first_units(&why.replace(is_hidden, " "), MAX).to_owned()
}

/// The texts of a value that is one text or a list, whatever else is in it.
fn strings(value: &Value) -> Vec<String> {
    match value {
        Value::String(text) => vec![text.clone()],
        Value::Array(list) => list.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        _ => Vec::new(),
    }
}

/// A value of a contract as a reason quotes it: at most 40 characters, and none that hides.
fn shown(value: Option<&Value>) -> String {
    const MAX: usize = 40;
    let text = match value {
        None | Some(Value::Null) => "nothing".to_owned(),
        Some(Value::String(text)) => text.replace(is_hidden, " "),
        Some(Value::Bool(is)) => is.to_string(),
        Some(Value::Number(number)) => number.as_f64().map(json::number).unwrap_or_default(),
        Some(Value::Array(_)) => "a list".to_owned(),
        Some(Value::Object(_)) => "a table".to_owned(),
    };
    match text.char_indices().nth(MAX - 1) {
        Some((cut, last)) if cut + last.len_utf8() < text.len() => format!("{}…", &text[..cut]),
        _ => text,
    }
}
