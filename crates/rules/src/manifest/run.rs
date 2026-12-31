//! A tile's scripts for whoever runs them.
//!
//! A board shows a tile as far as its file is right ([`super::Manifest`]). A script is not run like that: without a secret
//! that it asked for, or at other hours, it would do something else than the file says. So here anything that is wrong is a
//! reason not to run it, and the reason is for whoever builds the tile.

use std::path::{Component, Path, PathBuf};

use serde_json::{Map, Value};

use super::scripts::{JOBS_MAX, Receives};
use super::window::Window;
use super::{Every, Kind, project};
use crate::clock::Zone;
use crate::intake::Intake;
use crate::jobs::{Ask, Shown, digest};
use crate::json;
use crate::projects;
use crate::secrets::{MAX, SecretName};
use crate::text::{first_units, trim};

pub(super) type Object = Map<String, Value>;

/// A script to start: a file in its tile's folder, without a shell.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Script {
    /// As the file has it. With another one it is another script.
    pub command: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    /// What it gets of the workspace's secrets.
    pub secrets: Vec<SecretName>,
    /// It wants the workspace's database to be there.
    pub uses_database: bool,
    /// Where it runs, if that is in a project.
    pub project: Option<projects::Name>,
}

/// The script that fetches a tile's contents again and again, where the workspace runs it.
#[derive(Clone, Debug, PartialEq)]
pub struct Refreshing {
    pub script: Script,
    every: Every,
    /// The hours in which it runs every few minutes.
    pub window: Option<Window>,
    /// It writes files, so it does not run in a workspace that is full.
    pub writes_files: bool,
    /// It gets what is sent to its tile's push address.
    pub receives: bool,
    /// Its tile shows what it prints.
    pub is_shown: bool,
}

impl Refreshing {
    /// What the `widget.json` of the tile in this folder says of it; `None` when it has none that runs here.
    pub fn of(manifest: &Object, folder: &Path) -> Option<Result<Self, String>> {
        let refresh = manifest.get("refresh").filter(|refresh| !refresh.is_null())?;
        // It runs at a connector, or nowhere.
        if manifest.contains_key("runsAt") {
            return None;
        }
        Some(Self::read(refresh, manifest, folder))
    }

    fn read(refresh: &Value, manifest: &Object, folder: &Path) -> Result<Self, String> {
        let kind = Kind::of(manifest);
        match kind {
            Kind::Embed => return Err("an embed has no data, so it has no refresh script; remove \"refresh\"".into()),
            Kind::Site => return Err("a site has no data, so it has no refresh script; remove \"refresh\" (a job of another widget can build its files)".into()),
            Kind::Memory => return Err("this tile shows what the assistant knows and has no data, so it has no refresh script; remove \"refresh\"".into()),
            Kind::Widget | Kind::Script => {}
        }
        let declared = Declared { what: "refresh", script: refresh.as_object(), manifest };
        let script = declared.script(folder)?;
        let every = declared.get("every").and_then(Value::as_str).and_then(|every| Every::read(every).ok());
        let every = every.ok_or("\"refresh.every\" must be a number followed by m, h or d, at least \"1m\"")?;
        let writes_files = declared.yes_or_no("files", "the script writes the file space")?;
        declared.yes_or_no("whileAsleep", "the script also runs while nobody looks, waking a sleeping workspace for it")?;
        let window = declared.get("window").map(|window| Window::read(window, every.signed())).transpose()?;
        let receives = declared.get("receives").map(Receives::read).transpose()?.is_some();
        Ok(Self { script, every, window, writes_files, receives, is_shown: kind == Kind::Script })
    }

    /// When it runs next after a run that began at `last`; `ended` is when it last ended its window for the day.
    pub fn next_run(&self, last: i64, zone: &Zone, ended: Option<i64>) -> i64 {
        let every = self.every.signed();
        self.window.map_or(last.saturating_add(every), |window| window.next_run(last, every, zone, ended))
    }
}

impl Script {
    /// The one that connects the tile in this folder to a service, which only the person starts; `None` when it has none.
    pub fn connecting(manifest: &Object, folder: &Path) -> Option<Result<Self, String>> {
        let connect = manifest.get("connect").filter(|connect| !connect.is_null())?;
        let declared = Declared { what: "connect", script: connect.as_object(), manifest };
        Some(declared.script(folder))
    }

    /// The one with which the tile in this folder reads a file, and which files that are; `None` when it has none.
    pub fn reading(manifest: &Object, folder: &Path) -> Option<Result<(Self, Intake), String>> {
        let intake = manifest.get("intake").filter(|intake| !intake.is_null())?;
        let declared = Declared { what: "intake", script: intake.as_object(), manifest };
        Some(Intake::read(intake).and_then(|reads| Ok((declared.script(folder)?, reads))))
    }
}

/// A long script, which only the person starts.
#[derive(Clone, Debug, PartialEq)]
pub struct LongScript {
    pub script: Script,
    pub title: String,
    /// It may run so long.
    pub limit: Every,
    /// What the person answers when they start it.
    pub ask: Option<Ask>,
}

impl LongScript {
    /// What the `widget.json` of the tile in this folder says of its job with this name; `None` when it has none.
    pub fn of(manifest: &Object, name: &str, folder: &Path) -> Option<Result<Self, String>> {
        let jobs = manifest.get("jobs").and_then(Value::as_object)?;
        if jobs.len() > JOBS_MAX {
            return Some(Err(format!("\"jobs\" may name at most {JOBS_MAX} jobs")));
        }
        let job = jobs.get(name)?;
        Some(Self::read(&Declared { what: &format!("jobs.{name}"), script: job.as_object(), manifest }, name, folder))
    }

    fn read(declared: &Declared, name: &str, folder: &Path) -> Result<Self, String> {
        let script = declared.script(folder)?;
        let limit = Every::limit(declared.get("limit")).ok_or_else(|| format!("\"{}.limit\" must be a number followed by m or h, from 1m to 12h", declared.what))?;
        let ask = declared.get("ask").map(Ask::read).transpose().map_err(|problem| format!("\"{}.{}\" {}", declared.what, problem.field, problem.rule))?;
        let title = declared.get("title").and_then(Value::as_str).map(trim).filter(|title| !title.is_empty());
        Ok(Self { script, title: first_units(title.unwrap_or(name), 80).to_owned(), limit, ask })
    }

    /// Whether this is what the page showed the person, by its [digest](crate::jobs::digest).
    pub fn is(&self, shown: &str) -> bool {
        let Self { script: Script { command, secrets, project, .. }, limit, ask, .. } = self;
        digest(Shown { command, limit_ms: limit.ms(), secrets, project: project.as_deref(), ask: ask.as_ref() }) == shown
    }
}

/// Whether something of the tile uses the workspace's database: its queries, or one of its scripts. Nothing of a tile whose
/// scripts run at a connector does.
pub fn uses_database(manifest: &Object) -> bool {
    let has_queries = manifest.get("queries").and_then(Value::as_object).is_some_and(|queries| !queries.is_empty());
    !manifest.contains_key("runsAt") && (has_queries || scripts(manifest).any(|script| script.get("database") == Some(&Value::Bool(true))))
}

/// The secrets that the tile's scripts ask for, also those of a script with which something else is wrong.
pub fn secrets(manifest: &Object) -> impl Iterator<Item = SecretName> {
    let named = scripts(manifest).filter_map(|script| script.get("secrets")?.as_array()).flatten();
    named.filter_map(|name| SecretName::try_from(name.as_str()?).ok())
}

fn scripts(manifest: &Object) -> impl Iterator<Item = &Object> {
    let object = |name: &str| manifest.get(name).and_then(Value::as_object);
    let jobs = object("jobs").into_iter().flat_map(|jobs| jobs.values().filter_map(Value::as_object));
    object("refresh").into_iter().chain(object("connect")).chain(jobs).chain(object("actions"))
}

/// A script as a widget.json has it: `what` it is there, and what is said of it.
pub(super) struct Declared<'a> {
    pub what: &'a str,
    pub script: Option<&'a Object>,
    pub manifest: &'a Object,
}

impl Declared<'_> {
    fn get(&self, field: &str) -> Option<&Value> {
        self.script?.get(field)
    }

    fn command(&self) -> Result<&str, String> {
        let command = self.get("command").and_then(Value::as_str).map(trim).filter(|command| !command.is_empty());
        command.ok_or_else(|| format!("\"{}.command\" must be a non-empty string", self.what))
    }

    fn secrets(&self) -> Result<Vec<SecretName>, String> {
        let what = self.what;
        let Some(value) = self.get("secrets") else { return Ok(Vec::new()) };
        let list = value.as_array().filter(|list| list.len() <= MAX).ok_or_else(|| format!("\"{what}.secrets\" must be a list of at most {MAX} secret names"))?;
        let mut names = Vec::new();
        for value in list {
            let text = value.as_str().map_or_else(|| json::stringify(value), str::to_owned);
            let name = SecretName::try_from(if value.is_string() { text.as_str() } else { "" });
            let name = name.map_err(|why| format!("\"{what}.secrets\": \"{}\" is not usable: {why}", first_units(&text, 64)))?;
            if !names.contains(&name) {
                names.push(name);
            }
        }
        Ok(names)
    }

    fn yes_or_no(&self, field: &str, yes: &str) -> Result<bool, String> {
        let said = self.get(field).map_or(Some(false), Value::as_bool);
        said.ok_or_else(|| format!("\"{}.{field}\" is true ({yes}) or false", self.what))
    }

    pub fn script(&self, folder: &Path) -> Result<Script, String> {
        let (command, secrets) = (self.command()?, self.secrets()?);
        let uses_database = self.yes_or_no("database", "the script uses the workspace database")?;
        let project = self.manifest.get("project").map(project).transpose().map_err(|why| format!("\"project\": {why}"))?;
        let mut words = command.split_whitespace().map(str::to_owned);
        let program = below(folder, &words.next().unwrap_or_default()).ok_or_else(|| {
            let (what, tile) = (self.what, folder.file_name().unwrap_or_default().display());
            format!("the {what} script must be inside widgets/{tile}/, such as ./{}.mjs", what.trim_start_matches("jobs."))
        })?;
        Ok(Script { command: command.to_owned(), program, args: words.collect(), secrets, uses_database, project })
    }
}

/// Where a path leads from a folder, if that is into it.
fn below(folder: &Path, path: &str) -> Option<PathBuf> {
    let mut at = folder.to_owned();
    for part in Path::new(path).components() {
        match part {
            Component::ParentDir => _ = at.pop(),
            part => at.push(part),
        }
    }
    // A folder is not in itself, and `.` as the last part would say that it is.
    let at: PathBuf = at.components().collect();
    (at != folder && at.starts_with(folder)).then_some(at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn object(value: Value) -> Object {
        value.as_object().unwrap().clone()
    }

    fn refreshing(refresh: Value, more: Value) -> Option<Result<Refreshing, String>> {
        let mut manifest = object(json!({ "title": "A", "refresh": { "command": " ./refresh.py  --all\t7 ", "every": "6h" } }));
        if let Some(refresh) = refresh.as_object() {
            manifest["refresh"].as_object_mut().unwrap().extend(refresh.clone());
        } else {
            manifest.insert("refresh".into(), refresh);
        }
        manifest.extend(object(more));
        Refreshing::of(&manifest, Path::new("/workspace/widgets/a"))
    }

    #[test]
    fn a_script_is_a_file_of_its_tile_and_what_it_gets() {
        let read = refreshing(json!({ "secrets": ["KEY", "TOKEN", "KEY"], "window": { "from": "05:00", "until": "07:00", "every": "5m" }, "database": true }), json!({}));
        let read = read.unwrap().unwrap();
        let (key, token) = ("KEY".try_into().unwrap(), "TOKEN".try_into().unwrap());
        let script = Script {
            command: "./refresh.py  --all\t7".into(),
            program: "/workspace/widgets/a/refresh.py".into(),
            args: vec!["--all".into(), "7".into()],
            secrets: vec![key, token],
            uses_database: true,
            project: None,
        };
        assert_eq!((&read.script, read.window.is_some(), read.is_shown, read.writes_files), (&script, true, false, false));
        assert!(refreshing(json!({ "files": true }), json!({})).unwrap().unwrap().writes_files);
        assert!(refreshing(json!({}), json!({ "kind": "script" })).unwrap().unwrap().is_shown);
        assert_eq!(refreshing(json!(null), json!({})), None);
        assert_eq!(refreshing(json!({}), json!({ "runsAt": "home" })), None);

        let manifest = object(json!({ "connect": { "command": "bin/connect.sh", "secrets": ["KEY"], "title": 5 } }));
        let connect = Script::connecting(&manifest, Path::new("/w/widgets/a")).unwrap().unwrap();
        assert_eq!((connect.program, connect.args.len(), connect.secrets.len()), ("/w/widgets/a/bin/connect.sh".into(), 0, 1));
        assert_eq!(Script::connecting(&object(json!({ "title": "A" })), Path::new("/w")), None);
    }

    #[test]
    fn a_tile_uses_the_database_by_its_queries_or_a_script() {
        let uses = |manifest: Value| uses_database(&object(manifest));
        let script = json!({ "command": "./a.sh", "database": true });
        for manifest in
            [json!({ "queries": { "all": { "sql": "select 1" } } }), json!({ "refresh": script }), json!({ "connect": script }), json!({ "jobs": { "a": {}, "b": script } })]
        {
            assert!(uses(manifest.clone()), "{manifest}");
        }
        for manifest in [json!({}), json!({ "queries": {}, "refresh": { "database": false }, "jobs": [script] }), json!({ "refresh": script, "runsAt": "home" })] {
            assert!(!uses(manifest.clone()), "{manifest}");
        }
    }

    #[test]
    fn a_job_is_what_the_page_showed() {
        let ask = json!({ "type": "date", "label": "Since", "max": "today" });
        let job = json!({ "command": " ./import.py all ", "title": " Import everything ", "secrets": ["TOKEN", "KEY"], "limit": "90m", "ask": ask });
        let mut manifest = object(json!({ "project": "coach", "jobs": { "import": job, "plain": { "command": "./import.py" } } }));
        let read = |manifest: &Object, name: &str| LongScript::of(manifest, name, Path::new("/w/widgets/a"));
        let import = read(&manifest, "import").unwrap().unwrap();
        assert_eq!((&*import.script.command, import.script.args.len(), &*import.title, import.limit.ms()), ("./import.py all", 1, "Import everything", 90 * 60_000));
        assert_eq!(import.script.project.as_deref(), Some("coach"));
        let shown = |project| {
            let secrets: [SecretName; 2] = ["KEY", "TOKEN"].map(|name| name.try_into().unwrap());
            digest(Shown { command: "./import.py all", limit_ms: 90 * 60_000, secrets: &secrets, project, ask: import.ask.as_ref() })
        };
        assert!(import.is(&shown(Some("coach"))) && !import.is(&shown(None)));
        let plain = read(&manifest, "plain").unwrap().unwrap();
        assert_eq!((&*plain.title, plain.limit.ms(), &plain.ask), ("plain", 60 * 60_000, &None));
        assert_eq!(read(&manifest, "other"), None);

        for (job, why) in [
            (json!("./a.sh"), "\"jobs.a.command\" must be a non-empty string"),
            (json!({ "command": "./a.sh", "limit": "13h" }), "\"jobs.a.limit\" must be a number followed by m or h, from 1m to 12h"),
            (json!({ "command": "./a.sh", "ask": { "type": "text" } }), "\"jobs.a.ask.type\" must be \"choice\" or \"date\""),
            (json!({ "command": "/bin/sh" }), "the jobs.a script must be inside widgets/a/, such as ./a.mjs"),
        ] {
            manifest.insert("jobs".into(), json!({ "a": job }));
            assert_eq!(read(&manifest, "a"), Some(Err(why.into())));
        }
        manifest.insert("jobs".into(), (0..=JOBS_MAX).map(|n| (format!("j{n}"), json!({}))).collect::<Object>().into());
        assert_eq!(read(&manifest, "j0"), Some(Err("\"jobs\" may name at most 10 jobs".into())));
    }

    #[test]
    fn it_leads_nowhere_else() {
        let at = |path: &str| below(Path::new("/w/widgets/a"), path);
        for (path, leads) in [("./x.sh", "x.sh"), ("x/../y//z.sh", "y/z.sh"), ("../a/x.sh", "x.sh"), ("/w/widgets/a/x.sh", "x.sh")] {
            assert_eq!(at(path), Some(Path::new("/w/widgets/a").join(leads)), "{path}");
        }
        for path in ["", ".", "./", "..", "../b/x.sh", "/bin/sh", "../../../../../bin/sh", "../ab/x.sh", "x/.."] {
            assert_eq!(at(path), None, "{path}");
        }
    }

    #[test]
    fn anything_wrong_is_why_it_does_not_run() {
        let wrong = [
            (json!({ "command": " " }), json!({}), "\"refresh.command\" must be a non-empty string"),
            (json!("./refresh.py"), json!({}), "\"refresh.command\" must be a non-empty string"),
            (json!({ "every": "5s" }), json!({}), "\"refresh.every\" must be a number followed by m, h or d, at least \"1m\""),
            (json!({ "secrets": "KEY" }), json!({}), "\"refresh.secrets\" must be a list of at most 50 secret names"),
            (json!({ "secrets": ["KEY", "BOARD_X"] }), json!({}), "\"refresh.secrets\": \"BOARD_X\" is not usable: The name of a key may not start with BOARD_"),
            (json!({ "secrets": [5] }), json!({}), "\"refresh.secrets\": \"5\" is not usable: The name of a key is"),
            (json!({ "database": 1 }), json!({}), "\"refresh.database\" is true (the script uses the workspace database) or false"),
            (json!({ "window": {} }), json!({}), "\"refresh.window.from\" is a time of day"),
            (json!({ "command": "../b/x.sh" }), json!({}), "the refresh script must be inside widgets/a/, such as ./refresh.mjs"),
            (json!({}), json!({ "project": "public" }), "\"project\": must be the name of a project"),
            (json!({}), json!({ "kind": "embed" }), "an embed has no data"),
            (json!({}), json!({ "kind": "site" }), "a site has no data"),
            (json!({}), json!({ "kind": "memory" }), "this tile shows what the assistant knows"),
        ];
        for (refresh, more, why) in wrong {
            let said = refreshing(refresh, more).unwrap().unwrap_err();
            assert!(said.starts_with(why), "{said}");
        }
        let connect = Script::connecting(&object(json!({ "connect": { "command": "./c.sh", "database": "yes" } })), Path::new("/w/widgets/a"));
        assert_eq!(connect, Some(Err("\"connect.database\" is true (the script uses the workspace database) or false".into())));
    }
}
