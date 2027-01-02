//! The scripts of a tile, each a file in its folder: the one that fetches its contents on a schedule, the one that
//! connects a service, the one that reads a file, and the jobs that the person starts.

use std::fmt;

use schemars::JsonSchema;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

use super::{Reading, button, short, window::Window};
use crate::checked::words;
use crate::intake::Intake;
use crate::jobs::Ask;
use crate::names::ConnectorName;
use crate::said::{HUB, Sentence};
use crate::secrets::{self, SecretName};
use crate::text::{code_points, first_units, trim};
use crate::{json, say};

const MINUTE: u64 = 60_000;
const HOUR: u64 = 60 * MINUTE;
pub(super) const JOBS_MAX: usize = 10;
const JOB_LONGEST: u64 = 12 * HOUR;
const PLACES_MAX: usize = 8;

/// The script that fetches the tile's contents again and again.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetRefresh")]
pub struct Refresh {
    pub command: String,
    pub every: Every,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<SecretName>,
    /// Outside its window too it runs while nobody looks: a workspace that sleeps is woken for it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub while_asleep: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<Window>,
    /// What is sent to the tile's push address goes to this script, and not into the tile as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receives: Option<Receives>,
}

words! {
    /// What the refresh script takes of what is sent to the tile's push address.
    #[schemars(rename = "WidgetReceives")]
    Receives, "something that a refresh script receives" {
        /// JSON, whoever sends it.
        Json = "json",
        /// What an iPhone sends of Apple Health. The page shows how the iPhone is set up for that.
        AppleHealth = "apple-health",
    }
}

impl Receives {
    pub(super) fn read(value: &Value) -> Result<Self, String> {
        let named = value.as_str().and_then(|name| name.parse().ok());
        named.ok_or_else(|| "refresh.receives must be \"json\" (what is sent to the tile's push address goes to the script) or \"apple-health\" (the same, and the page shows how an iPhone sends Apple Health there)".into())
    }
}

/// A span of time as the file writes it: a number and `m`, `h` or `d`.
#[derive(Clone, Debug, PartialEq, Eq, JsonSchema)]
#[schemars(inline, with = "String")]
pub struct Every {
    text: String,
    ms: u64,
}

/// The script that connects a service, which only the person starts.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetConnect")]
pub struct Connect {
    pub command: String,
    /// What the button says.
    pub title: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<SecretName>,
}

/// A long script that the person starts.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetJob")]
pub struct Job {
    pub command: String,
    pub title: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub secrets: Vec<SecretName>,
    /// How long it may run.
    pub limit: Every,
    /// The one question that the person answers when they start it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<Ask>,
}

/// The refresh script runs at a connector of the account and never in the workspace.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetRunsAt")]
pub struct RunsAt {
    pub connector: ConnectorName,
    /// What it wants to reach there; the person gives the addresses.
    pub reaches: Vec<Place>,
    /// The tile has something that a connector does not run, so its script runs nowhere.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    refused: bool,
    /// The codes of the problems that say what.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refused_for: Vec<String>,
}

/// A place in a home's network.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetReach")]
pub struct Place {
    /// The script finds the address in `BOARD_REACH_<NAME>`.
    pub name: String,
    /// What the person is asked for.
    pub label: String,
}

impl RunsAt {
    /// Why its script runs nowhere, if it does not: what else the tile has that no connector runs.
    pub fn refused(&self) -> Option<Sentence> {
        self.refused.then(|| Sentence::joined(self.refused_for.iter().filter_map(|code| Some(HUB.code(code)?.say([])))))
    }
}

impl Every {
    pub fn ms(&self) -> u64 {
        self.ms
    }

    pub(super) fn read(text: &str) -> Result<Self, String> {
        Self::of(text, &[('m', MINUTE), ('h', HOUR), ('d', 24 * HOUR)]).ok_or_else(|| "must be a number followed by m, h or d, at least 1m (e.g. \"15m\")".into())
    }

    /// How long a job may run, by what its `limit` says.
    pub(super) fn limit(said: Option<&Value>) -> Option<Self> {
        let limit = Self::of(said.map_or(Some("1h"), Value::as_str)?, &[('m', MINUTE), ('h', HOUR)])?;
        (limit.ms <= JOB_LONGEST).then_some(limit)
    }

    fn of(text: &str, units: &[(char, u64)]) -> Option<Self> {
        let (number, unit) = units.iter().find_map(|(name, ms)| Some((text.strip_suffix(*name)?, ms)))?;
        if number.is_empty() || number.starts_with('0') || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        Some(Self { text: text.to_owned(), ms: number.parse::<u64>().unwrap_or(u64::MAX).saturating_mul(*unit) })
    }

    pub(super) fn signed(&self) -> i64 {
        self.ms.try_into().unwrap_or(i64::MAX)
    }
}

impl Serialize for Every {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.text)
    }
}

impl fmt::Display for Every {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

impl Reading<'_> {
    pub(super) fn refresh(&mut self, object: &Map<String, Value>, command: String, every: Every) -> Refresh {
        let part = |name: &str| object.get("refresh").and_then(|refresh| refresh.get(name));
        let secrets = self.secrets(part("secrets"), "refresh.secrets");
        let asleep = part("whileAsleep");
        if asleep.is_some_and(|asleep| !asleep.is_boolean()) {
            self.warn("refresh.whileAsleep must be true (the script also runs while nobody looks at the board, waking a sleeping workspace for it) or false; it is ignored");
        }
        let window = part("window")
            .and_then(|window| Window::read(window, every.signed()).map_err(|problem| self.error(format!("{problem}; the workspace does not run the script until it is"))).ok());
        let receives = part("receives")
            .and_then(|receives| Receives::read(receives).map_err(|problem| self.error(format!("{problem}; the workspace does not run the script until it is"))).ok());
        self.database(part("database"), "refresh", "the script uses", "does not run the script");
        Refresh { command, every, secrets, while_asleep: asleep.is_some_and(|asleep| *asleep == true), window, receives }
    }

    pub(super) fn connect(&mut self, value: &Value, tile: &str) -> Option<Connect> {
        let command = value.get("command").and_then(Value::as_str).map(trim).filter(|command| !command.is_empty());
        let (Some(object), Some(command)) = (value.as_object(), command) else {
            self.warn("connect must be { \"command\": \"./connect.mjs\", \"title\", \"secrets\" }; it is ignored");
            return None;
        };
        self.unknown_fields("connect", object, &["command", "title", "secrets", "database"]);
        self.database(object.get("database"), "connect", "the script uses", "does not run the script");
        let title = match object.get("title") {
            Some(Value::String(title)) if !trim(title).is_empty() => button(title, 60),
            title => {
                let usual = first_units(&format!("Connect {tile}"), 60).to_owned();
                if title.is_some() {
                    self.warn(format!("connect.title must be a short text, such as \"Connect Strava\"; \"{usual}\" is shown instead"));
                }
                usual
            }
        };
        Some(Connect { command: command.to_owned(), title, secrets: self.secrets(object.get("secrets"), "connect.secrets") })
    }

    pub(super) fn intake(&mut self, value: &Value) -> Option<Intake> {
        Intake::read(value).map_err(|problem| self.error(format!("{problem}; the tile reads no file by itself until it is"))).ok()
    }

    pub(super) fn jobs(&mut self, value: &Value) -> indexmap::IndexMap<String, Job> {
        let mut jobs = indexmap::IndexMap::new();
        let Value::Object(object) = value else {
            self.error(
                "jobs must be an object of named jobs, such as { \"backfill\": { \"command\": \"./backfill.mjs\", \"title\": \"Import everything\", \"limit\": \"6h\" } }; they are left out",
            );
            return jobs;
        };
        if object.len() > JOBS_MAX {
            self.error(format!("jobs may name at most {JOBS_MAX} jobs; they are left out"));
            return jobs;
        }
        for (name, job) in json::entries(object) {
            if !is_name(name, 40, b'-') {
                let name = json::quoted(first_units(name, 40));
                self.error(format!("{name} is not a job name: lower case letters, digits and \"-\", starting with a letter, at most 40; the job is left out"));
                continue;
            }
            let part = format!("jobs.{name}");
            match self.job(job, &part) {
                Ok(job) => _ = jobs.insert(name.clone(), job),
                Err(what) => self.error(format!("{part}{what}; the job is left out")),
            }
        }
        jobs
    }

    fn job(&mut self, value: &Value, part: &str) -> Result<Job, String> {
        let object = value.as_object().ok_or(" must be { \"command\": \"./backfill.mjs\", \"title\", \"secrets\", \"limit\" }")?;
        self.unknown_fields(part, object, &["command", "title", "secrets", "limit", "database", "ask"]);
        self.database(object.get("database"), part, "the job uses", "does not start the job");
        let text = |name: &str| short(object.get(name)?, usize::MAX);
        let command = text("command").ok_or(" needs \"command\", such as \"./backfill.mjs\"")?;
        let title = text("title").ok_or(" needs \"title\": what the tile offers to start, such as \"Import everything since 2020\"")?;
        let limit = Every::limit(object.get("limit")).ok_or(" has a \"limit\" that is not a number followed by m or h of at most 12 hours, such as \"6h\"")?;
        let ask = object.get("ask").map(Ask::read).transpose().map_err(|problem| format!(".{} {}", problem.field, problem.rule))?;
        Ok(Job { command, title: button(&title, 80), secrets: self.secrets(object.get("secrets"), &format!("{part}.secrets")), limit, ask })
    }

    /// The connector at which the refresh script runs. What a connector does not run is a fault, and the script runs
    /// nowhere until that goes.
    pub(super) fn runs_at(&mut self, object: &Map<String, Value>, refresh: Option<&mut Refresh>) -> Option<RunsAt> {
        let Some(connector) = object.get("runsAt") else {
            if object.contains_key("reaches") {
                self.remark(say!("problem.reaches_without_runs_at"));
            }
            return None;
        };
        let Some(connector) = connector.as_str().and_then(|name| ConnectorName::try_from(name).ok()) else {
            self.fault(say!("problem.runs_at_name"));
            return None;
        };
        let Some(refresh) = refresh else {
            self.remark(say!("problem.runs_at_no_refresh"));
            return None;
        };
        let asks = |name: &str| object.get("refresh").and_then(|refresh| refresh.get(name)).is_some_and(|asks| *asks == true);
        let mut refused_for = Vec::new();
        let mut refuse = |refused: bool, what: crate::said::Sentence| {
            if refused {
                refused_for.extend(what.said.as_ref().map(|said| said.code.clone()));
                self.fault(what);
            }
        };
        refuse(asks("database"), say!("problem.runs_at_database"));
        refuse(asks("files"), say!("problem.runs_at_files"));
        refuse(refresh.receives.is_some(), say!("problem.runs_at_receives"));
        refuse(object.contains_key("project"), say!("problem.runs_at_project"));
        refuse(object.contains_key("connect"), say!("problem.runs_at_connect"));
        refuse(object.contains_key("jobs"), say!("problem.runs_at_jobs"));
        let reaches = object.get("reaches").map_or_else(|| Some(Vec::new()), places);
        let queries = object.contains_key("queries").then(|| say!("problem.runs_at_queries"));
        if let Some(queries) = queries {
            self.remark(queries);
        }
        if reaches.is_none() {
            let what = say!("problem.runs_at_reaches");
            refused_for.extend(what.said.as_ref().map(|said| said.code.clone()));
            self.fault(what);
        }
        // A connector runs whether or not the workspace sleeps.
        if std::mem::take(&mut refresh.while_asleep) {
            self.remark(say!("problem.runs_at_while_asleep"));
        }
        Some(RunsAt { connector, reaches: reaches.unwrap_or_default(), refused: !refused_for.is_empty(), refused_for })
    }

    /// The names of the secrets that a script gets, each once. A name that is not allowed is left out here, and the
    /// workspace refuses to run the script.
    pub(super) fn secrets(&mut self, value: Option<&Value>, part: &str) -> Vec<SecretName> {
        let mut names = Vec::new();
        let Some(value) = value else { return names };
        let Value::Array(list) = value else {
            self.warn(format!("{part} must be a list of secret names, such as [\"WEATHER_API_KEY\"]; it is ignored"));
            return names;
        };
        if list.len() > secrets::MAX {
            self.warn(format!("{part} may name at most {} secrets; it is ignored", secrets::MAX));
            return names;
        }
        for value in list {
            let text = value.as_str().map_or_else(|| json::stringify(value), str::to_owned);
            // Another value than a text is no name, whatever it looks like.
            match SecretName::try_from(if value.is_string() { text.as_str() } else { "" }) {
                Ok(name) if names.contains(&name) => {}
                Ok(name) => names.push(name),
                Err(why) => self.warn(format!("{part}: {} is not used. {why}", json::quoted(first_units(&text, 64)))),
            }
        }
        names
    }

    /// `database` says that a script uses the workspace's database, which is made before the script runs. It stands in the
    /// file for the workspace alone.
    fn database(&mut self, value: Option<&Value>, part: &str, uses: &str, outcome: &str) {
        if value.is_some_and(|value| !value.is_boolean()) {
            self.warn(format!("{part}.database must be true ({uses} the workspace database) or false; the workspace {outcome} until it is"));
        }
    }
}

/// `reaches`: at most eight places, each name once; `None` when it is no such list.
fn places(value: &Value) -> Option<Vec<Place>> {
    let list = value.as_array().filter(|list| list.len() <= PLACES_MAX)?;
    let mut places: Vec<Place> = Vec::new();
    for place in list {
        let object = place.as_object().filter(|place| place.keys().all(|key| key == "name" || key == "label"))?;
        let name = object.get("name")?.as_str().filter(|name| is_name(name, 24, b'_') && !places.iter().any(|place| place.name == *name))?;
        let label = object.get("label")?.as_str().filter(|label| !trim(label).is_empty() && code_points(label) <= 80 && !label.contains(|c: char| c.is_ascii_control()))?;
        places.push(Place { name: name.to_owned(), label: trim(label).to_owned() });
    }
    Some(places)
}

/// A name inside a widget.json: small letters, digits and `also`, a letter first.
pub(super) fn is_name(name: &str, max: usize, also: u8) -> bool {
    name.len() <= max && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == also)
}

#[cfg(test)]
mod tests {
    use super::super::tests::{read, right, said};
    use super::*;
    use serde_json::json;

    fn refresh(more: Value) -> Value {
        let mut refresh = json!({ "command": "./refresh.mjs", "every": "6h" });
        refresh.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        json!({ "refresh": refresh })
    }

    #[test]
    fn a_span_of_time_is_a_number_and_a_unit() {
        for (text, ms) in [("1m", 60_000), ("15m", 900_000), ("6h", 21_600_000), ("2d", 172_800_000), ("99999999999999999999d", u64::MAX)] {
            let every = Every::read(text).unwrap();
            assert_eq!((every.ms(), json!(every)), (ms, json!(text)));
        }
        for text in ["", "m", "0m", "05m", "5", "5s", "5 m", "-5m", "1.5h", "m5", "٥m"] {
            assert!(Every::read(text).is_err(), "{text}");
        }
    }

    #[test]
    fn a_script_gets_the_secrets_it_may_have() {
        let tile = right(refresh(json!({ "secrets": ["API_KEY", "TOKEN_2", "API_KEY"], "whileAsleep": true, "database": true })));
        let refresh_script = tile.refresh.unwrap();
        assert_eq!(json!(refresh_script), json!({ "command": "./refresh.mjs", "every": "6h", "secrets": ["API_KEY", "TOKEN_2"], "whileAsleep": true }));
        let wrong = said(refresh(json!({ "secrets": ["lower", 5, "API_KEY"], "whileAsleep": "yes", "database": 1 })));
        assert!(wrong[0].starts_with("refresh.secrets: \"lower\" is not used. ") && wrong[1].starts_with("refresh.secrets: \"5\" is not used. "), "{wrong:?}");
        assert!(wrong[2].starts_with("refresh.whileAsleep must be true") && wrong[3].starts_with("refresh.database must be true"), "{wrong:?}");
        assert_eq!(said(refresh(json!({ "secrets": "API_KEY" }))), ["refresh.secrets must be a list of secret names, such as [\"WEATHER_API_KEY\"]; it is ignored"]);
        let many: Vec<_> = (0..=secrets::MAX).map(|at| format!("KEY_{at}")).collect();
        assert_eq!(said(refresh(json!({ "secrets": many }))).len(), 1);
    }

    #[test]
    fn a_script_receives_what_it_says() {
        for receives in ["json", "apple-health"] {
            let tile = right(refresh(json!({ "receives": receives })));
            assert_eq!(json!(tile.refresh.unwrap())["receives"], receives);
        }
        for wrong in [json!(true), json!("Health-Auto-Export"), json!(null)] {
            let (tile, said) = read(refresh(json!({ "receives": wrong })));
            assert_eq!((tile.unwrap().refresh.unwrap().receives, said.len()), (None, 1), "{wrong}");
            assert!(said[0].starts_with("refresh.receives must be \"json\" ") && said[0].ends_with("; the workspace does not run the script until it is"), "{said:?}");
        }
    }

    #[test]
    fn the_button_that_connects_has_a_title() {
        let title = |connect: Value| read(json!({ "connect": connect })).0.unwrap().connect.map(|connect| connect.title);
        assert_eq!(title(json!({ "command": " ./c.mjs " })).as_deref(), Some("Connect Meter readings"));
        assert_eq!(title(json!({ "command": "./c.mjs", "title": " Connect\n\tthe shop " })).as_deref(), Some("Connect the shop"));
        assert_eq!(title(json!({ "command": "./c.mjs", "title": "x".repeat(70) })), Some("x".repeat(60)));
        assert_eq!(
            said(json!({ "connect": { "command": "./c.mjs", "title": 5 } })),
            ["connect.title must be a short text, such as \"Connect Strava\"; \"Connect Meter readings\" is shown instead"]
        );
        assert_eq!(title(json!({ "command": " " })), None);
        assert_eq!(title(json!("./c.mjs")), None);
    }

    #[test]
    fn a_tile_reads_the_files_that_its_script_knows() {
        let intake = right(json!({ "intake": { "command": "./intake.py", "files": ["xlsx", "csv", "csv"], "$note": "" } })).intake.unwrap();
        assert_eq!(json!(intake), json!({ "command": "./intake.py", "files": ["xlsx", "csv"] }));
        for (name, takes) in [("Bill 3.XLSX", true), ("a.b.csv", true), (".csv", false), ("csv", false), ("a.csv.pdf", false), ("a.", false)] {
            assert_eq!(intake.takes(name), takes, "{name}");
        }
        let wrong = [
            json!("./intake.py"),
            json!({ "command": "./intake.py", "files": ["csv"], "kinds": 1 }),
            json!({ "command": "", "files": ["csv"] }),
            json!({ "command": "./intake.py", "files": [] }),
            json!({ "command": "./intake.py", "files": [".csv"] }),
            json!({ "command": "./intake.py", "files": ["CSV"] }),
        ];
        for intake in wrong {
            let said = said(json!({ "intake": intake }));
            assert!(said.len() == 1 && said[0].ends_with("; the tile reads no file by itself until it is"), "{said:?}");
        }
    }

    #[test]
    fn a_job_that_is_not_right_is_left_out_alone() {
        let job = json!({ "command": " ./b.mjs ", "title": "Import\neverything" });
        let jobs = json!({
            "backfill": job, "Bad": job, "a": 5, "b": { "title": "x" }, "c": { "command": "./c" }, "d": { "command": "./d", "title": "x", "limit": "13h" },
            "e": { "command": "./e", "title": "x", "limit": "12h", "ask": 5 }, "f": { "command": "./f", "title": "x", "limit": "720m", "secrets": ["KEY"] },
        });
        let (tile, said) = read(json!({ "jobs": jobs }));
        let jobs = tile.unwrap().jobs;
        assert_eq!(json!(jobs["backfill"]), json!({ "command": "./b.mjs", "title": "Import everything", "limit": "1h" }));
        assert_eq!((jobs.len(), jobs["f"].limit.ms()), (2, 12 * HOUR));
        assert_eq!(said.len(), 6, "{said:?}");
        assert!(said.iter().all(|said| said.ends_with("; the job is left out")), "{said:?}");
        let many: Map<_, _> = (0..11).map(|at| (format!("j{at}"), job.clone())).collect();
        assert_eq!(super::super::tests::said(json!({ "jobs": many })), ["jobs may name at most 10 jobs; they are left out"]);
    }

    #[test]
    fn a_connector_runs_a_script_that_needs_nothing_of_the_workspace() {
        let at_home = |more: Value| {
            let mut file = refresh(json!({}));
            file["runsAt"] = json!("home");
            for (key, value) in more.as_object().unwrap() {
                if key == "refresh" { file["refresh"].as_object_mut().unwrap().extend(value.as_object().unwrap().clone()) } else { file[key] = value.clone() }
            }
            file
        };
        let tile = right(at_home(json!({ "reaches": [{ "name": "door", "label": " The door " }] })));
        assert_eq!(json!(tile.runs_at), json!({ "connector": "home", "reaches": [{ "name": "door", "label": "The door" }] }));
        let refused = |more: Value| read(at_home(more)).0.unwrap().runs_at.unwrap().refused_for;
        let all = refused(json!({ "refresh": { "database": true, "files": true, "receives": "json" }, "project": "x", "connect": 1, "jobs": {}, "reaches": 1 }));
        assert_eq!(all, ["database", "files", "receives", "project", "connect", "jobs", "reaches"].map(|what| format!("problem.runs_at_{what}")));
        for reaches in [
            json!([{ "name": "Door", "label": "x" }]),
            json!([{ "name": "a", "label": "" }]),
            json!([{ "name": "a", "label": "x", "at": 1 }]),
            json!(vec![json!({ "name": "a", "label": "x" }); 2]),
        ] {
            assert_eq!(refused(json!({ "reaches": reaches })), ["problem.runs_at_reaches"], "{reaches}");
        }
        let (tile, problems) = read(at_home(json!({ "refresh": { "whileAsleep": true } })));
        assert_eq!((tile.unwrap().refresh.unwrap().while_asleep, problems.len()), (false, 1));
        for more in [json!({ "runsAt": "home" }), json!({ "reaches": [] }), json!({ "runsAt": "Home" })] {
            assert_eq!(said(more.clone()).len(), 1, "{more}");
        }
    }
}
