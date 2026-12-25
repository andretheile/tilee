//! `[settings]` of a contract: the values that a person may set for a project.

use std::collections::{BTreeMap, HashMap};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::shown;
use crate::Language;
use crate::checked::{checked_text, words};
use crate::json;
use crate::secrets::{RESERVED_NAMES, RESERVED_PREFIXES, is_variable};
use crate::text::{code_points, is_hidden, trim};

/// The settings that a package declares, in its order. In JSON they have the form of the contract's section, with one
/// way of writing each; reading that is checking it again.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "Value")]
pub struct Settings {
    /// The package's switch that stops it reading a `.env` file. It is no setting: its programs always get it as `1`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_dotenv_env: Option<SettingName>,
    #[serde(rename = "optional")]
    pub all: Vec<Setting>,
}

/// One value that the package's programs read: no secret, and the project's alone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "Value")]
#[schemars(rename = "DeclaredSetting")]
pub struct Setting {
    #[serde(rename = "env")]
    pub name: SettingName,
    #[serde(flatten)]
    pub kind: Kind,
    /// As a program gets it; an empty one is not set. Without a default the package needs a value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<Words>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub help: Option<Words>,
    /// Whether the page shows it under "More".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub advanced: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Kind {
    Text {
        max_length: usize,
    },
    Number {
        #[serde(skip_serializing_if = "Option::is_none")]
        min: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        max: Option<i64>,
    },
    /// With `health` it lets the package have data of the person's health, so only the person turns it on.
    Switch {
        #[serde(rename = "consent", skip_serializing_if = "std::ops::Not::not", serialize_with = "consent")]
        #[schemars(extend("const" = "health"))]
        health: bool,
    },
    Choice {
        choices: Vec<Choice>,
    },
    /// Any number of the choices, joined by commas.
    Choices {
        choices: Vec<Choice>,
    },
    /// Always the account's time zone, and never set for a project.
    TimeZone,
    /// Always the account's language, and never set for a project.
    Language,
}

#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "SettingChoice")]
pub struct Choice {
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<Words>,
}

/// A text in up to eight languages, of which English is always one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "SettingWords")]
pub struct Words(BTreeMap<String, String>);

impl Words {
    pub fn english(&self) -> &str {
        self.0.get(ENGLISH).map_or("", String::as_str)
    }

    /// Each language with its text.
    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(language, text)| (language.as_str(), text.as_str()))
    }
}

/// What a program gets for a setting.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Given {
    /// Empty: the program does not get it.
    pub value: String,
    pub from: Origin,
}

words! {
    /// Where the value of a setting comes from.
    #[schemars(rename = "SettingFrom")]
    Origin, "where a setting's value comes from" {
        Person = "person",
        Default = "default",
        /// The default, because what the person set does not fit the package as it is now.
        Unfit = "unfit",
        Account = "account",
        /// The package needs a value and has none, so its programs do not start.
        Missing = "missing",
    }
}

/// What a project always has from its person's account.
#[derive(Clone, Copy, Debug)]
pub struct FromAccount<'a> {
    pub time_zone: &'a str,
    pub language: Language,
}

checked_text! {
    /// A setting's name, which is that of a variable in the environment of the project's programs. It is none that
    /// could change where a program connects, which code it runs, or how the workspace's tools run.
    SettingName, check_name, NoSettingName
}

/// Why a text is no setting's name.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoSettingName {
    #[error("\"{0}\" is not a name of an environment variable: capital letters, digits and _, starting with a letter, 2 to 64 characters")]
    Form(String),
    #[error(
        "{0} starts with {1}, which the workspace keeps for its own variables (the database's, Python's, the locale's, the project's, the tools'): give the setting a name of the package's own, such as one with its prefix"
    )]
    Prefix(String, &'static str),
    #[error("{0} is a variable of the workspace's own (it changes how programs run): give the setting a name of the package's own")]
    Reserved(String),
    #[error("{0} holds {1}: the proxy and the certificates are the workspace's to set, never a setting")]
    Part(String, &'static str),
}

/// The start of names that no setting has, besides those that no secret has: the database's, Python's, the locale's,
/// the project's own and the certificates'.
const PREFIXES: [&str; 5] = ["PG", "PYTHON", "LC_", "PROJECT_", "SSL_CERT_"];
const NAMES: [&str; 2] = ["TZ", "NO_PROXY"];
/// What no setting's name has anywhere in it.
const PARTS: [&str; 2] = ["PROXY", "CA_BUNDLE"];

fn check_name(name: &str) -> Result<(), NoSettingName> {
    if !is_variable(name) {
        return Err(NoSettingName::Form(shown(Some(&name.into()))));
    }
    if let Some(prefix) = RESERVED_PREFIXES.iter().chain(&PREFIXES).find(|prefix| name.starts_with(*prefix)) {
        return Err(NoSettingName::Prefix(name.to_owned(), prefix));
    }
    if RESERVED_NAMES.iter().chain(&NAMES).any(|reserved| *reserved == name) {
        return Err(NoSettingName::Reserved(name.to_owned()));
    }
    match PARTS.iter().find(|part| name.contains(*part)) {
        Some(part) => Err(NoSettingName::Part(name.to_owned(), part)),
        None => Ok(()),
    }
}

const ENGLISH: &str = "en";
const LANGUAGES_MAX: usize = 8;
const LABEL_MAX: usize = 60;
const HELP_MAX: usize = 300;
/// The most characters of a text whose contract does not say.
const TEXT_LENGTH: usize = 120;
const TEXT_LENGTH_MAX: usize = 200;
/// A number is within these, whatever its own bounds.
const NUMBER_MAX: i64 = 999_999_999;
const CHOICES: std::ops::RangeInclusive<usize> = 2..=24;

impl Settings {
    /// The most settings of a project.
    pub const MAX: usize = 32;
    /// The most bytes that all values of a project have together.
    const VALUES_MAX_BYTES: usize = 4 * 1024;
    /// The most bytes of the settings as JSON.
    const MAX_BYTES: usize = 64 * 1024;

    pub fn get(&self, name: &str) -> Option<&Setting> {
        self.all.iter().find(|setting| *setting.name == *name)
    }

    /// Whether a project may have what `set` gives for each setting, with the default of every other: all values
    /// together have their bound.
    pub fn check_together<'a>(&'a self, set: impl Fn(&Setting) -> Option<&'a str>) -> Result<(), String> {
        let own = self.all.iter().filter(|setting| !setting.is_the_accounts());
        let bytes: usize = own.filter_map(|setting| set(setting).or(setting.default.as_deref())).map(str::len).sum();
        let most = Self::VALUES_MAX_BYTES;
        if bytes > most { Err(format!("the values together are {bytes} bytes, more than the {most} a project's settings hold")) } else { Ok(()) }
    }

    /// Reads the section, and says what was left out of it and why. `others` are the other variables that the contract
    /// names, each with the place where it does; no setting is one of them.
    pub(super) fn read(section: &Value, others: &HashMap<String, String>) -> Result<(Self, Vec<String>), String> {
        let Value::Object(section) = section else { return Err("[settings] must be a table".to_owned()) };
        let mut settings = Self::default();
        if let Some(name) = section.get("no_dotenv_env") {
            let name = SettingName::read(Some(name)).map_err(|why| format!("[settings].no_dotenv_env: {why}"))?;
            if let Some(place) = others.get(&*name) {
                return Err(format!("[settings].no_dotenv_env: {name} is named in {place} of the same contract"));
            }
            settings.no_dotenv_env = Some(name);
        }
        let list = match section.get("optional") {
            None | Some(Value::Null) => &[],
            Some(Value::Array(list)) => list.as_slice(),
            Some(_) => return Err("[settings].optional must be a list of tables, [ { env = \"…\", type = \"…\", … }, … ]".to_owned()),
        };
        if list.len() > Self::MAX + usize::from(settings.no_dotenv_env.is_some()) {
            return Err(format!("[settings].optional has {} entries; a project has at most {} settings", list.len(), Self::MAX));
        }
        let mut notes = Vec::new();
        for (i, entry) in list.iter().enumerate() {
            // A contract of today lists the package's switch among its settings as well.
            if let Some(switch) = &settings.no_dotenv_env
                && entry.get("env").and_then(Value::as_str) == Some(switch)
            {
                notes.push(format!(
                    "{switch} is the contract's no_dotenv_env, the package's switch for a .env file, which is never a setting: its entry in [settings].optional is left out"
                ));
                continue;
            }
            let at = format!("[settings].optional[{i}]");
            let setting = Setting::read(entry, &at, others)?;
            if settings.get(&setting.name).is_some() {
                return Err(format!("{at}: {} is declared a second time", setting.name));
            }
            settings.all.push(setting);
        }
        if settings.all.len() > Self::MAX {
            return Err(format!("[settings].optional has {} settings; a project has at most {}", settings.all.len(), Self::MAX));
        }
        settings.check_together(|_| None).map_err(|why| format!("[settings]: the defaults: {why}"))?;
        let bytes = json::stringify(&serde_json::to_value(&settings).unwrap_or_default()).len();
        if bytes > Self::MAX_BYTES {
            return Err(format!(
                "[settings] is {} KB as declared, more than the {} KB a project's settings may take: shorten labels, help or choices",
                bytes.div_ceil(1024),
                Self::MAX_BYTES / 1024
            ));
        }
        Ok((settings, notes))
    }
}

impl TryFrom<Value> for Settings {
    type Error = String;

    fn try_from(section: Value) -> Result<Self, String> {
        Self::read(&section, &HashMap::new()).map(|(settings, _)| settings)
    }
}

impl SettingName {
    fn read(name: Option<&Value>) -> Result<Self, NoSettingName> {
        name.and_then(Value::as_str).map_or_else(|| Err(NoSettingName::Form(shown(name))), Self::try_from)
    }
}

impl Setting {
    /// Whether the package needs a value and gives none itself.
    pub fn is_required(&self) -> bool {
        self.default.is_none() && !self.is_the_accounts()
    }

    /// Whether it is always the account's, and never set for a project.
    pub fn is_the_accounts(&self) -> bool {
        matches!(self.kind, Kind::TimeZone | Kind::Language)
    }

    /// Whether only the person sets it, and no assistant may suggest it: it is about their health.
    pub fn needs_consent(&self) -> bool {
        self.kind == Kind::Switch { health: true }
    }

    /// The value that somebody sets, as a program gets it; or why it is none, in words that follow the setting's name.
    /// An empty one is "not set". The page says the same while it is typed (`shell/src/rules/project-settings.ts`);
    /// `docs/test-vectors/project-settings.json` has the cases for both.
    pub fn check(&self, value: &Value) -> Result<String, String> {
        let needed = |why: &str| if self.is_required() { Err(why.to_owned()) } else { Ok(String::new()) };
        if !self.is_the_accounts() && (value.is_null() || value == "") {
            return needed("must be set: the package needs a value");
        }
        let value = self.kind.check(value)?;
        if value.is_empty() { needed("must have at least one of the choices") } else { Ok(value) }
    }

    /// What a program gets, when the person set `set`.
    pub fn given(&self, set: Option<&str>, account: FromAccount<'_>) -> Given {
        let set = set.map(|value| self.check(&value.into()));
        let (value, from) = match (&self.kind, set, &self.default) {
            (Kind::TimeZone, ..) => (account.time_zone.to_owned(), Origin::Account),
            (Kind::Language, ..) => (account.language.as_str().to_owned(), Origin::Account),
            (_, Some(Ok(value)), _) => (value, Origin::Person),
            (_, Some(Err(_)), Some(default)) => (default.clone(), Origin::Unfit),
            (_, None, Some(default)) => (default.clone(), Origin::Default),
            (_, _, None) => (String::new(), Origin::Missing),
        };
        Given { value, from }
    }

    fn read(entry: &Value, at: &str, others: &HashMap<String, String>) -> Result<Self, String> {
        let Value::Object(entry) = entry else { return Err(format!("{at}: must be a table, {{ env = \"…\", type = \"…\", … }}")) };
        let name = SettingName::read(entry.get("env")).map_err(|why| format!("{at}: \"env\" {why}"))?;
        let at = format!("{at} ({name})");
        if let Some(place) = others.get(&*name) {
            return Err(format!("{at}: {name} is named in {place} of the same contract; a setting is a variable of its own"));
        }
        Self::read_named(name, entry).map_err(|why| format!("{at}: {why}"))
    }

    fn read_named(name: SettingName, entry: &Map<String, Value>) -> Result<Self, String> {
        let Some(ty) = entry.get("type").and_then(Value::as_str).and_then(Type::named) else {
            let types = Type::ALL.map(Type::as_str).join(", ");
            return Err(format!("\"type\" is \"{}\"; it must be one of {types} (or the older string, int, bool, iana_timezone)", shown(entry.get("type"))));
        };
        let fields = [&["env", "type", "default", "label", "help", "description", "advanced"], ty.fields()].concat();
        if let Some((extra, _)) = json::entries(entry).find(|(field, _)| !fields.contains(&field.as_str())) {
            let extra = shown(Some(&extra.as_str().into()));
            return Err(format!("has \"{extra}\", which a setting of the type {ty} does not have (it takes {})", fields.join(", ")));
        }
        let label = entry.get("label").map(|label| Words::read(label, "\"label\"", LABEL_MAX)).transpose()?;
        let help = match (entry.get("help"), entry.get("description")) {
            (Some(_), Some(_)) => return Err("has both \"help\" and \"description\"; keep \"help\" (\"description\" is its older name)".to_owned()),
            (Some(help), None) => Some(Words::read(help, "\"help\"", HELP_MAX)?),
            (None, Some(help)) => Some(Words::read(help, "\"description\"", HELP_MAX)?),
            (None, None) => None,
        };
        let mut kind = Kind::read(ty, entry)?;
        let default = entry.get("default").map(|default| kind.default(default)).transpose()?;
        if let Some(consent) = entry.get("consent") {
            if consent != "health" {
                return Err(format!("\"consent\" must be \"health\" (\"{}\")", shown(Some(consent))));
            }
            if default.as_deref() != Some("false") {
                return Err("a switch with consent = \"health\" must have default = false: only the person turns it on".to_owned());
            }
            kind = Kind::Switch { health: true };
        }
        let advanced = match entry.get("advanced") {
            None => false,
            Some(advanced) => advanced.as_bool().ok_or("\"advanced\" must be true or false")?,
        };
        Ok(Self { name, kind, default, label, help, advanced })
    }
}

impl TryFrom<Value> for Setting {
    type Error = String;

    fn try_from(entry: Value) -> Result<Self, String> {
        Self::read(&entry, "the setting", &HashMap::new())
    }
}

fn consent<S: serde::Serializer>(_: &bool, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str("health")
}

words! {
    /// The types as a contract names them.
    Type, "a type of setting" {
        Text = "text",
        Number = "number",
        Switch = "switch",
        Choice = "choice",
        Choices = "choices",
        TimeZone = "time_zone",
        Language = "language",
    }
}

impl Type {
    /// The type of a name, which may be the older one that contracts of today still have.
    fn named(name: &str) -> Option<Self> {
        match name {
            "string" => Some(Self::Text),
            "int" => Some(Self::Number),
            "bool" => Some(Self::Switch),
            "iana_timezone" => Some(Self::TimeZone),
            _ => name.parse().ok(),
        }
    }

    /// The fields that only an entry of this type has.
    fn fields(self) -> &'static [&'static str] {
        match self {
            Self::Text => &["max_length"],
            Self::Number => &["min", "max"],
            Self::Switch => &["consent"],
            Self::Choice | Self::Choices => &["choices"],
            Self::TimeZone | Self::Language => &[],
        }
    }
}

impl Kind {
    fn read(ty: Type, entry: &Map<String, Value>) -> Result<Self, String> {
        Ok(match ty {
            Type::Text => {
                let most = entry.get("max_length").map_or(Some(TEXT_LENGTH), |most| usize::try_from(json::whole(most)?).ok());
                let most = most.filter(|most| (1..=TEXT_LENGTH_MAX).contains(most));
                Self::Text { max_length: most.ok_or_else(|| format!("\"max_length\" must be a whole number from 1 to {TEXT_LENGTH_MAX}"))? }
            }
            Type::Number => {
                let bound = |field: &str| match entry.get(field) {
                    None => Ok(None),
                    Some(bound) => json::whole(bound)
                        .filter(|bound| bound.abs() <= NUMBER_MAX)
                        .map(Some)
                        .ok_or_else(|| format!("\"{field}\" must be a whole number, at most {NUMBER_MAX} either way")),
                };
                let (min, max) = (bound("min")?, bound("max")?);
                if min.zip(max).is_some_and(|(min, max)| min > max) {
                    return Err("\"min\" must not be more than \"max\"".to_owned());
                }
                Self::Number { min, max }
            }
            Type::Switch => Self::Switch { health: false },
            Type::Choice => Self::Choice { choices: Choice::read_all(entry.get("choices"))? },
            Type::Choices => Self::Choices { choices: Choice::read_all(entry.get("choices"))? },
            Type::TimeZone => Self::TimeZone,
            Type::Language => Self::Language,
        })
    }

    /// A value that is one; or why it is not.
    fn check(&self, value: &Value) -> Result<String, String> {
        match self {
            Self::Text { max_length } => {
                let text = value.as_str().ok_or("must be a text")?;
                if text.contains(is_hidden) {
                    return Err("must be one line of plain text, without control or direction characters".to_owned());
                }
                if code_points(text) > *max_length { Err(format!("must be at most {max_length} characters")) } else { Ok(text.to_owned()) }
            }
            Self::Number { min, max } => {
                let number = whole(value).ok_or_else(|| format!("must be a whole number, such as 10 (at most {NUMBER_MAX} either way)"))?;
                match (min, max) {
                    (Some(min), _) if number < *min => Err(format!("must be at least {min}")),
                    (_, Some(max)) if number > *max => Err(format!("must be at most {max}")),
                    _ => Ok(number.to_string()),
                }
            }
            Self::Switch { .. } => match (value, value.as_str()) {
                (Value::Bool(true), _) | (_, Some("true")) => Ok("true".to_owned()),
                (Value::Bool(false), _) | (_, Some("false")) => Ok("false".to_owned()),
                _ => Err("must be true or false".to_owned()),
            },
            Self::Choice { choices } => match choices.iter().find(|choice| value.as_str() == Some(&choice.value)) {
                Some(choice) => Ok(choice.value.clone()),
                None => Err(format!("must be one of the choices' values ({})", Choice::values(choices.iter(), ", "))),
            },
            Self::Choices { choices } => {
                let parts: Vec<Value> = match value {
                    Value::String(text) => text.split(',').map(Value::from).collect(),
                    Value::Array(parts) => parts.clone(),
                    _ => return Err("must be the chosen values joined by commas, such as \"run,ride\", or \"\" for none".to_owned()),
                };
                let mut chosen = vec![false; choices.len()];
                for part in &parts {
                    let Some(i) = part.as_str().map(trim).and_then(|part| choices.iter().position(|choice| choice.value == part)) else {
                        let part = part.as_str().map_or_else(|| part.clone(), |part| trim(part).into());
                        return Err(format!("has \"{}\", which is none of the choices' values", shown(Some(&part))));
                    };
                    if std::mem::replace(&mut chosen[i], true) {
                        return Err(format!("has \"{}\" twice", choices[i].value));
                    }
                }
                Ok(Choice::values(choices.iter().zip(chosen).filter_map(|(choice, chosen)| chosen.then_some(choice)), ","))
            }
            Self::TimeZone => Err("is the account's time zone, which is not set for a project".to_owned()),
            Self::Language => Err("is the account's language, which is not set for a project".to_owned()),
        }
    }

    /// The default of an entry: a value that fits, as TOML writes it (`false`, `10`) or as text.
    fn default(&self, default: &Value) -> Result<String, String> {
        let accounts = |is: fn(&str) -> bool, what: &str| match default.as_str().filter(|text| is(text)) {
            Some(text) => Ok(text.to_owned()),
            None => Err(format!("\"default\" must be {what} (\"{}\"); the account's is always taken", shown(Some(default)))),
        };
        match self {
            Self::TimeZone => accounts(is_time_zone, "a time zone's name, such as UTC or Europe/Berlin"),
            Self::Language => accounts(is_language, "a language, such as en or de"),
            _ if default.is_null() || default == "" => Ok(String::new()),
            _ => self.check(default).map_err(|why| format!("\"default\" {why} (\"{}\")", shown(Some(default)))),
        }
    }
}

/// A whole number that somebody set or typed.
fn whole(value: &Value) -> Option<i64> {
    let Some(text) = value.as_str() else { return json::whole(value).filter(|number| number.abs() <= NUMBER_MAX) };
    let digits = text.strip_prefix('-').unwrap_or(text);
    let is_written = digits == "0" || ((1..=9).contains(&digits.len()) && !digits.starts_with('0') && digits.bytes().all(|b| b.is_ascii_digit()));
    is_written.then(|| text.parse().ok()).flatten()
}

/// Whether a text has the form of a time zone's name. Whether there is one of it does not matter: it is never used.
fn is_time_zone(text: &str) -> bool {
    let mut parts = text.split('/');
    let is_part = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"_+-".contains(&b));
    text.len() <= 64 && text.starts_with(|c: char| c.is_ascii_alphabetic()) && parts.clone().count() <= 3 && parts.all(is_part)
}

/// Whether a text has the form of a language's tag, such as `de` or `de-AT`.
fn is_language(text: &str) -> bool {
    let (language, rest) = text.split_once('-').map_or((text, None), |(language, rest)| (language, Some(rest)));
    let is_part = |part: &str| (1..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric());
    let is_rest = |rest: &str| rest.split('-').count() <= 2 && rest.split('-').all(is_part);
    matches!(language.len(), 2 | 3) && language.bytes().all(|b| b.is_ascii_lowercase()) && rest.is_none_or(is_rest)
}

impl Choice {
    fn read_all(list: Option<&Value>) -> Result<Vec<Self>, String> {
        let list = list.and_then(Value::as_array).filter(|list| CHOICES.contains(&list.len()));
        let list = list.ok_or_else(|| format!("\"choices\" must be {} to {} choices, each {{ value = \"…\", label = \"…\" }}", CHOICES.start(), CHOICES.end()))?;
        let mut choices: Vec<Self> = Vec::with_capacity(list.len());
        for (i, choice) in list.iter().enumerate() {
            let at = format!("\"choices\"[{i}]");
            let Value::Object(fields) = choice else { return Err(format!("{at} must be a table {{ value = \"…\", label = \"…\" }}")) };
            if let Some((extra, _)) = json::entries(fields).find(|(field, _)| !matches!(field.as_str(), "value" | "label")) {
                return Err(format!("{at} has \"{}\"; a choice takes value and label", shown(Some(&extra.as_str().into()))));
            }
            let is_value = |value: &&str| (1..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
            let Some(value) = fields.get("value").and_then(Value::as_str).filter(is_value) else {
                return Err(format!("{at}: \"value\" must be 1 to 64 letters, digits, \".\", \"_\" or \"-\" (\"{}\")", shown(fields.get("value"))));
            };
            if choices.iter().any(|choice| choice.value == value) {
                return Err(format!("{at}: \"value\" is \"{value}\" a second time"));
            }
            let label = fields.get("label").map(|label| Words::read(label, &format!("{at}.label"), LABEL_MAX)).transpose()?;
            choices.push(Self { value: value.to_owned(), label });
        }
        Ok(choices)
    }

    fn values<'a>(choices: impl Iterator<Item = &'a Self>, between: &str) -> String {
        choices.map(|choice| choice.value.as_str()).collect::<Vec<_>>().join(between)
    }
}

impl Words {
    /// The words of a text in English, or of a table by language, each of at most `max` characters.
    fn read(words: &Value, at: &str, max: usize) -> Result<Self, String> {
        let one = |text: &Value, at: &str| {
            let text = text.as_str().filter(|text| !trim(text).is_empty()).ok_or_else(|| format!("{at} must be a short text"))?;
            if text.contains(is_hidden) {
                return Err(format!("{at} must be plain text on one line, without control or direction characters"));
            }
            let text = trim(text);
            if code_points(text) > max { Err(format!("{at} must be at most {max} characters")) } else { Ok(text.to_owned()) }
        };
        let table = match words {
            Value::String(_) => return Ok(Self([(ENGLISH.to_owned(), one(words, at)?)].into())),
            Value::Object(table) => table,
            _ => return Err(format!("{at} must be a text, or a table by language such as {{ en = \"…\", de = \"…\" }}")),
        };
        if !table.contains_key(ENGLISH) {
            return Err(format!("{at} must have the English text, en = \"…\" (the page falls back to it)"));
        }
        if table.len() > LANGUAGES_MAX {
            return Err(format!("{at} has more than {LANGUAGES_MAX} languages"));
        }
        let mut words = BTreeMap::new();
        for (language, text) in table.iter().collect::<BTreeMap<_, _>>() {
            if language.len() != 2 || !language.bytes().all(|b| b.is_ascii_lowercase()) {
                let language = shown(Some(&language.as_str().into()));
                return Err(format!("{at} has \"{language}\", which is not a language (two lower-case letters, such as en or de)"));
            }
            words.insert(language.clone(), one(text, &format!("{at}.{language}"))?);
        }
        Ok(Self(words))
    }
}
