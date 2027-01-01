//! What a tile's `widget.json` says: what it is called, how large it is, what kind of tile it makes and which scripts,
//! queries and actions it has.
//!
//! An agent writes the file, and a person reads what is wrong with it. So a file is read as far as it goes: a part that
//! is not right is left out and said, and only what a tile cannot be shown without makes it none.

mod actions;
mod kind;
mod queries;
mod run;
mod scripts;
mod setup;
mod sql;
mod window;

use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::Regex;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;

use crate::addresses::WebHost;
use crate::fields::{self, Version, keep, one_of};
use crate::intake::Intake;
use crate::names::{PublishedFrom, TileName};
use crate::problems::Problems;
use crate::said::Sentence;
use crate::secrets::SecretName;
use crate::text::{code_points, first_units, is_control_or_bidi, trim, units};
use crate::{Language, json, projects, say};

pub use actions::{Acting, Action, Actions, Agreed, Failed as ActionFailed, Failure as ActionFailure};
pub use kind::{Kind, Reach};
pub use queries::{Parameter, Query};
pub use run::{LongScript, Refreshing, Script, secrets, uses_database};
pub use scripts::{Connect, Every, Job, Place, Receives, Refresh, RunsAt};
pub use setup::{Does, Step};
pub use window::{Window, windows_over_limit};

/// The columns of a board's grid, which is the most that a tile is wide.
pub(crate) const COLUMNS: u32 = 12;
/// The most rows that a tile is high.
pub(crate) const ROWS: u32 = 48;

const TITLE_MAX: usize = 80;
const DESCRIPTION_MAX: usize = 500;
const TAKES_MAX: usize = 160;
const EMBED_URL_MAX: usize = 2048;
/// The largest number of a version of anything.
const VERSION_MAX: u32 = 1_000_000;

/// A tile's `widget.json`, in which everything is right. What it does not have, the file did not say, or not rightly. As
/// JSON it is what a board tells its owner of a tile.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "WidgetManifest")]
pub struct Manifest {
    version: Version,
    pub title: String,
    pub size: Size,
    /// How it opens over the board. One that does not say opens at the usual size.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opens: Option<Opens>,
    /// The version of the form of its contents, counted by the tile itself.
    pub data_version: u32,
    /// Its words in English and in German, for a tile that has both.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub en: Option<Words>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub de: Option<Words>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "is_widget")]
    pub kind: Kind,
    /// What an embed shows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embed: Option<Embed>,
    /// What a site shows: the name of its folder under `sites/`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<TileName>,
    /// Who published it from outside; `from` in the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published: Option<PublishedFrom>,
    /// What it is a copy of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<TakenFrom>,
    /// What the assistant can put into it from a file, a picture or a mail, in one line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub takes: Option<String>,
    /// The project it wraps, by its name in the workspace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<projects::Name>,
    /// It is made to know the people it is shared with. That is its word alone: it switches nothing on.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[schemars(extend("const" = true))]
    pub people: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh: Option<Refresh>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connect: Option<Connect>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intake: Option<Intake>,
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub queries: IndexMap<String, Query>,
    /// Long scripts that the person starts.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub jobs: IndexMap<String, Job>,
    /// What its buttons do at a service, once its person agreed to it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<Actions>,
    /// What the person does to set it up, in this order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub setup: Vec<Step>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs_at: Option<RunsAt>,
}

/// Columns and rows of the grid.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "WidgetSize")]
pub struct Size {
    pub w: u32,
    pub h: u32,
}

impl Default for Size {
    /// The size of a tile that says none.
    fn default() -> Self {
        Self { w: 4, h: 3 }
    }
}

/// The size of an opened tile, where it is not the usual one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "WidgetOpens")]
pub enum Opens {
    /// Room for a menu, or a list, beside what it opens.
    Wide,
}

/// Another site in a frame.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetEmbed")]
pub struct Embed {
    /// An https address without a name and a password.
    pub url: String,
}

/// A tile's words in one language; one that is left out is the tile's own.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "ManifestWords")]
pub struct Words {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// The title of the button that connects it.
    #[serde(skip_serializing_if = "Option::is_none")]
    connect: Option<String>,
    /// The titles of its steps, by their ids.
    #[serde(skip_serializing_if = "Option::is_none")]
    steps: Option<IndexMap<String, String>>,
}

/// `from` of a copy: the entry of the library, the starter or the idea it was taken from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[schemars(rename = "WidgetFrom")]
pub struct TakenFrom {
    pub entry: String,
    pub version: u32,
    /// The name of who offered it.
    pub by: String,
    /// The version of a gallery's project that came with it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project: Option<u32>,
    /// The language of a starter from when a starter had only one. Nothing reads it; people's files have it.
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<Language>,
    /// The hash of the files as they were taken. Only a tile with one learns of a newer version.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
}

impl TakenFrom {
    /// A tile of this version of an entry, which is `by` somebody.
    pub fn new(entry: impl Into<String>, version: u32, by: impl Into<String>) -> Self {
        Self { entry: entry.into(), version, by: by.into(), project: None, lang: None, hash: None }
    }
}

impl Manifest {
    /// The `widget.json` of a tile, or nothing when the tile cannot be shown; what is wrong is said under `file`.
    pub fn read(text: &str, file: &str, problems: &mut Problems) -> Option<Self> {
        let value = problems.json(file, text)?;
        Self::of(&value, file, problems)
    }

    /// The same for a file whose JSON has been read.
    pub fn of(value: &Value, file: &str, problems: &mut Problems) -> Option<Self> {
        Reading { file, problems }.manifest(value)
    }

    /// What the tile is called for a person who reads this language. Wherever a tile is named, it is named so.
    pub fn title_in(&self, language: Language) -> &str {
        self.words(language).and_then(|words| words.title.as_deref()).unwrap_or(&self.title)
    }

    pub fn description_in(&self, language: Language) -> Option<&str> {
        self.words(language).and_then(|words| words.description.as_deref()).or(self.description.as_deref())
    }

    /// The keys that its scripts get, by their names; one that several get is there for each.
    pub fn secrets(&self) -> impl Iterator<Item = &SecretName> {
        let scripts = self.refresh.iter().flat_map(|refresh| &refresh.secrets).chain(self.connect.iter().flat_map(|connect| &connect.secrets));
        scripts.chain(self.jobs.values().flat_map(|job| &job.secrets)).chain(self.actions.iter().flat_map(|actions| &actions.secrets))
    }

    /// What of it is told to anybody but its owner: what the tile shows, and nothing of how it is made.
    pub fn for_others(&self) -> Self {
        let words = |words: &Option<Words>| {
            let words = words.as_ref().filter(|words| words.title.is_some() || words.description.is_some())?;
            Some(Words { title: words.title.clone(), description: words.description.clone(), ..Words::default() })
        };
        Self {
            description: self.description.clone(),
            en: words(&self.en),
            de: words(&self.de),
            kind: if matches!(self.kind, Kind::Embed | Kind::Site) { self.kind } else { Kind::Widget },
            embed: self.embed.clone(),
            site: self.site.clone(),
            opens: self.opens,
            ..Self::new(self.title.clone(), self.size, self.data_version)
        }
    }

    fn words(&self, language: Language) -> Option<&Words> {
        match language {
            Language::En => self.en.as_ref(),
            Language::De => self.de.as_ref(),
        }
    }

    fn new(title: String, size: Size, data_version: u32) -> Self {
        Self {
            version: Version,
            title,
            size,
            opens: None,
            data_version,
            en: None,
            de: None,
            description: None,
            kind: Kind::Widget,
            embed: None,
            site: None,
            published: None,
            from: None,
            takes: None,
            project: None,
            people: false,
            refresh: None,
            connect: None,
            intake: None,
            queries: IndexMap::new(),
            jobs: IndexMap::new(),
            actions: None,
            setup: Vec::new(),
            runs_at: None,
        }
    }
}

impl Embed {
    /// Its host as an allowed host is named, with the port only when it is not 443.
    pub fn host(&self) -> String {
        embed_host(&self.url).map(String::from).unwrap_or_default()
    }

    /// The host that somebody typed to allow it, as [`Self::host`] names it.
    pub fn typed_host(typed: &str) -> Option<String> {
        let typed = trim(typed).to_lowercase();
        WebHost::try_from(typed.strip_suffix(":443").unwrap_or(&typed)).ok().map(String::from)
    }
}

/// The host of an https address that may be embedded.
fn embed_host(url: &str) -> Option<WebHost> {
    let url = Url::parse(url).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some_and(|password| !password.is_empty()) {
        return None;
    }
    let name = url.host_str()?;
    let host = url.port().map_or_else(|| name.to_owned(), |port| format!("{name}:{port}"));
    WebHost::try_from(host).ok()
}

/// A widget.json while it is read.
struct Reading<'a> {
    file: &'a str,
    problems: &'a mut Problems,
}

/// The fields without which there is no tile, or which may not be wrong in one.
struct Head {
    title: String,
    description: Option<String>,
    size: Option<Size>,
    data_version: Option<u32>,
    refresh: Option<(String, Every)>,
    kind: Kind,
    site: Option<TileName>,
    embed: Option<Embed>,
    project: Option<projects::Name>,
}

impl Reading<'_> {
    fn error(&mut self, what: impl Into<String>) {
        self.fault(Sentence::plain(what));
    }

    fn warn(&mut self, what: impl Into<String>) {
        self.remark(Sentence::plain(what));
    }

    fn fault(&mut self, what: Sentence) {
        self.problems.error(self.file, what, "");
    }

    fn remark(&mut self, what: Sentence) {
        self.problems.warning(self.file, what, "");
    }

    fn unknown_fields(&mut self, part: &str, object: &Map<String, Value>, known: &[&str]) {
        self.problems.unknown_fields(self.file, part, object, known);
    }

    fn manifest(&mut self, value: &Value) -> Option<Manifest> {
        let Value::Object(object) = value else {
            self.fault(say!("problem.not_object"));
            return None;
        };
        let head = Head::read(object).map_err(|faults| faults.into_iter().for_each(|fault| self.error(fault))).ok()?;
        self.unknown_fields(
            "",
            object,
            &[
                "version",
                "title",
                "description",
                "takes",
                "intake",
                "size",
                "opens",
                "dataVersion",
                "refresh",
                "kind",
                "embed",
                "site",
                "connect",
                "queries",
                "jobs",
                "actions",
                "setup",
                "from",
                "project",
                "people",
                "runsAt",
                "reaches",
                "en",
                "de",
            ],
        );
        let (en, de) = (self.words(object, "en", "English"), self.words(object, "de", "German"));
        let people = object.get("people");
        if people.is_some_and(|people| *people != true) {
            self.remark(say!("problem.people_not_true"));
        } else if people.is_some() && !head.kind.has_own_page() {
            self.remark(say!("problem.people_kind"));
        }
        if head.site.is_some() && head.kind != Kind::Site {
            self.remark(say!("problem.site_not_read"));
        }
        let opens = object.get("opens").map(Opens::deserialize);
        if matches!(opens, Some(Err(_))) {
            self.remark(say!("problem.opens"));
        }
        let usual = match head.kind {
            Kind::Site => Size { w: COLUMNS, h: 8 },
            Kind::Memory => Size { w: 4, h: 4 },
            Kind::Widget | Kind::Embed | Kind::Script => Size::default(),
        };
        // Only what has contents has a version of their form.
        let data_version = head.data_version.filter(|_| matches!(head.kind, Kind::Widget | Kind::Embed)).unwrap_or(1);
        let manifest = Manifest {
            description: head.description.clone(),
            kind: head.kind,
            opens: opens.and_then(Result::ok),
            en,
            de,
            ..Manifest::new(head.title.clone(), head.size.unwrap_or(usual), data_version)
        };
        match head.kind {
            Kind::Widget => Some(self.widget(object, head, manifest)),
            Kind::Embed => self.embed(object, head, manifest),
            Kind::Site => self.site(object, head, manifest),
            Kind::Memory => Some(self.memory(object, head, manifest)),
            Kind::Script => self.script(object, head, manifest),
        }
    }

    fn widget(&mut self, object: &Map<String, Value>, head: Head, manifest: Manifest) -> Manifest {
        if head.embed.is_some() {
            self.remark(say!("problem.embed_not_read"));
        }
        let mut manifest = Manifest { people: object.get("people").is_some_and(|people| *people == true), project: head.project, ..self.origin(object, manifest) };
        manifest.takes = object.get("takes").and_then(|takes| self.takes(takes));
        manifest.intake = object.get("intake").and_then(|intake| self.intake(intake));
        manifest.refresh = head.refresh.map(|(command, every)| self.refresh(object, command, every));
        manifest.connect = object.get("connect").and_then(|connect| self.connect(connect, &manifest.title));
        manifest.queries = object.get("queries").map(|queries| self.queries(queries)).unwrap_or_default();
        manifest.jobs = object.get("jobs").map(|jobs| self.jobs(jobs)).unwrap_or_default();
        manifest.actions = object.get("actions").and_then(|actions| self.actions(actions, object));
        manifest.setup = object.get("setup").map(|setup| self.setup(setup, &manifest)).unwrap_or_default();
        manifest.runs_at = self.runs_at(object, manifest.refresh.as_mut());
        manifest
    }

    /// Another site: it needs its address, and has no contents and no script.
    fn embed(&mut self, object: &Map<String, Value>, head: Head, manifest: Manifest) -> Option<Manifest> {
        if head.embed.is_none() {
            self.fault(say!("problem.embed_no_url"));
            return None;
        }
        if head.refresh.is_some() {
            self.remark(say!("problem.embed_refresh"));
        }
        if has(object, &["connect"]) {
            self.remark(say!("problem.embed_connect"));
        }
        if has(object, &["queries", "jobs", "actions"]) {
            self.remark(say!("problem.embed_queries"));
        }
        let manifest = Manifest { embed: head.embed, ..self.origin(object, manifest) };
        self.no_setup(object);
        Some(manifest)
    }

    /// The files of `sites/<site>/`: it needs that name, and has no contents and no script either.
    fn site(&mut self, object: &Map<String, Value>, head: Head, manifest: Manifest) -> Option<Manifest> {
        if head.site.is_none() {
            self.fault(say!("problem.site_no_name"));
            return None;
        }
        if head.embed.is_some() {
            self.remark(say!("problem.embed_not_read"));
        }
        if has(object, &["refresh", "connect", "queries", "jobs", "actions"]) {
            self.remark(say!("problem.site_no_data"));
        }
        self.no_setup(object);
        Some(Manifest { site: head.site, ..manifest })
    }

    /// What the assistant knows, which the page draws from the workspace's notes: nothing of it is here.
    fn memory(&mut self, object: &Map<String, Value>, head: Head, manifest: Manifest) -> Manifest {
        if head.embed.is_some() {
            self.remark(say!("problem.embed_not_read"));
        }
        if has(object, &["refresh", "connect", "queries", "jobs", "actions", "intake", "setup", "runsAt", "reaches", "project"]) {
            self.remark(say!("problem.memory_no_data"));
        }
        manifest
    }

    /// A person's own script, whose tile the page draws from what it printed.
    fn script(&mut self, object: &Map<String, Value>, head: Head, manifest: Manifest) -> Option<Manifest> {
        let Some((command, every)) = head.refresh else {
            self.fault(say!("problem.script_none"));
            return None;
        };
        if has(object, &["embed", "connect", "queries", "jobs", "actions", "intake", "setup", "runsAt", "reaches", "takes"]) {
            self.remark(say!("problem.script_ignored"));
        }
        Some(Manifest { refresh: Some(self.refresh(object, command, every)), project: head.project, ..manifest })
    }

    /// Steps and connectors are for a tile with a page of its own.
    fn no_setup(&mut self, object: &Map<String, Value>) {
        if has(object, &["setup"]) {
            self.warn("setup is read only for a tile with a page of its own; it is ignored");
        }
        if has(object, &["runsAt", "reaches"]) {
            self.remark(say!("problem.runs_at_no_refresh"));
        }
    }

    /// Where it came from: a source that publishes, or an entry it is a copy of.
    fn origin(&mut self, object: &Map<String, Value>, manifest: Manifest) -> Manifest {
        let Some(from) = object.get("from") else { return manifest };
        if from.get("source").is_some() {
            let published = serde_json::from_value(from.clone()).ok();
            if published.is_none() {
                self.warn("from must be { \"source\": \"<name>\", \"version\": \"<word>\" }, as a publish writes it; it is ignored");
            }
            return Manifest { published, ..manifest };
        }
        let from = TakenFrom::read(from);
        if from.is_none() {
            self.warn(
                "from must be { \"entry\": \"<id>\", \"version\": <number>, \"by\": \"<name>\", \"project\": <number>, \"lang\": \"<language>\", \"hash\": \"<sha256>\" }, as a take from the library writes it, \"project\" only for a gallery's project and \"lang\" only for a starter; it is ignored",
            );
        }
        Manifest { from, ..manifest }
    }

    fn takes(&mut self, value: &Value) -> Option<String> {
        let line = value.as_str().map(trim).filter(|line| !line.is_empty() && code_points(line) <= TAKES_MAX && !line.contains(is_control_or_bidi));
        if line.is_none() {
            self.remark(say!("problem.takes", n = TAKES_MAX as u32));
        }
        line.map(str::to_owned)
    }

    fn words(&mut self, object: &Map<String, Value>, key: &str, language: &str) -> Option<Words> {
        let Value::Object(object) = object.get(key)? else {
            self.warn(format!("{key} must be {{ \"title\", \"description\", \"connect\", \"steps\" }}, the tile's words in {language}; it is ignored"));
            return None;
        };
        self.unknown_fields(key, object, &["title", "description", "connect", "steps"]);
        let mut text = |name: &str, max: usize| {
            let text = short(object.get(name)?, max);
            if text.is_none() {
                self.warn(format!("{key}.{name} must be a text of 1 to {max} characters; it is ignored"));
            }
            text
        };
        let mut words = Words { title: text("title", TITLE_MAX), description: text("description", DESCRIPTION_MAX), connect: text("connect", TITLE_MAX), steps: None };
        if let Some(steps) = object.get("steps") {
            let step = |(id, title): (&String, &Value)| Some((id.clone(), short(title, TITLE_MAX).filter(|_| setup::is_id(id))?));
            words.steps = steps.as_object().and_then(|steps| json::entries(steps).map(step).collect());
            if words.steps.is_none() {
                self.warn(format!("{key}.steps must give each step of \"setup\" a title of 1 to {TITLE_MAX} characters, by its id; it is ignored"));
            }
        }
        (words != Words::default()).then_some(words)
    }
}

impl Head {
    fn read(object: &Map<String, Value>) -> Result<Self, Vec<String>> {
        let mut faults = Vec::new();
        let get = |name| object.get(name);
        if get("version").is_some_and(|version| json::whole(version) != Some(1)) {
            faults.push("version must be 1".into());
        }
        let title = keep(&mut faults, "title", Some(title(get("title"))));
        let description = keep(&mut faults, "description", get("description").map(description));
        let mut size = None;
        if let Some(value) = get("size")
            && let Some(object) = keep(&mut faults, "size", Some(fields::object(Some(value))))
        {
            let w = keep(&mut faults, "size.w", Some(fields::whole(object.get("w"), 1, COLUMNS)));
            let h = keep(&mut faults, "size.h", Some(fields::whole(object.get("h"), 1, ROWS)));
            size = w.zip(h).map(|(w, h)| Size { w, h });
        }
        let data_version = keep(&mut faults, "dataVersion", get("dataVersion").map(|version| fields::whole(Some(version), 1, VERSION_MAX)));
        let mut refresh = None;
        if let Some(value) = get("refresh")
            && let Some(object) = keep(&mut faults, "refresh", Some(fields::object(Some(value))))
        {
            let command =
                fields::text(object.get("command"), "a string").and_then(|command| if command.is_empty() { Err("must not be empty".into()) } else { Ok(command.to_owned()) });
            let command = keep(&mut faults, "refresh.command", Some(command));
            let every = keep(&mut faults, "refresh.every", Some(fields::text(object.get("every"), "a string").and_then(Every::read)));
            refresh = command.zip(every);
        }
        let kinds = ["widget", "embed", "site", "memory", "script"];
        let kind = get("kind").map(|kind| kind.as_str().filter(|kind| kinds.contains(kind)).map(|_| Kind::of(object)).ok_or_else(|| format!("must be {}", one_of(kinds))));
        let kind = keep(&mut faults, "kind", kind);
        let site = get("site").map(|site| {
            let name = TileName::try_from(fields::text(Some(site), "a site name")?);
            name.map_err(|_| "must be the name of a folder under sites/: lowercase letters, digits and hyphens, at most 40 characters".to_owned())
        });
        let site = keep(&mut faults, "site", site);
        let mut embed = None;
        if let Some(value) = get("embed")
            && let Some(object) = keep(&mut faults, "embed", Some(fields::object(Some(value))))
        {
            embed = keep(&mut faults, "embed.url", Some(embed_url(object.get("url")))).map(|url| Embed { url });
        }
        let project = keep(&mut faults, "project", get("project").map(project));
        match title {
            Some(title) if faults.is_empty() => Ok(Self { title, description, size, data_version, refresh, kind: kind.unwrap_or_default(), site, embed, project }),
            _ => Err(faults),
        }
    }
}

fn title(value: Option<&Value>) -> Result<String, String> {
    match trim(fields::text(value, "a string")?) {
        "" => Err("must not be empty".into()),
        title if code_points(title) > TITLE_MAX => Err(format!("must be at most {TITLE_MAX} characters")),
        title => Ok(title.to_owned()),
    }
}

fn description(value: &Value) -> Result<String, String> {
    let text = fields::text(Some(value), "a string")?;
    if code_points(text) > DESCRIPTION_MAX { Err(format!("must be at most {DESCRIPTION_MAX} characters")) } else { Ok(text.to_owned()) }
}

fn embed_url(value: Option<&Value>) -> Result<String, String> {
    let url = fields::text(value, "a string")?;
    if code_points(url) > EMBED_URL_MAX {
        return Err(format!("must be at most {EMBED_URL_MAX} characters"));
    }
    embed_host(url).map(|_| url.to_owned()).ok_or_else(|| "must be an https address such as \"https://example.org/\"".into())
}

fn project(value: &Value) -> Result<projects::Name, String> {
    let name = fields::text(Some(value), "a project name")?;
    let form = "must be the name of a project of the workspace (lower-case letters, digits and _, starting with a letter, at most 32 characters)";
    name.try_into().map_err(|_| form.to_owned())
}

/// A text with something in it, at most so long, without the space around it.
fn short(value: &Value, max: usize) -> Option<String> {
    value.as_str().map(trim).filter(|text| !text.is_empty() && units(text) <= max).map(str::to_owned)
}

/// A title of a button, on one line and cut to a length.
fn button(title: &str, max: usize) -> String {
    static CONTROLS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\x00-\x1f\x7f]+").unwrap());
    first_units(&CONTROLS.replace_all(trim(title), " "), max).to_owned()
}

fn has(object: &Map<String, Value>, fields: &[&str]) -> bool {
    fields.iter().any(|field| object.contains_key(*field))
}

impl TakenFrom {
    fn read(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        if object.keys().any(|key| !["entry", "version", "by", "project", "lang", "hash"].contains(&key.as_str())) {
            return None;
        }
        let text = |key: &str| object.get(key).and_then(Value::as_str);
        let version = |key: &str| fields::whole(object.get(key), 1, VERSION_MAX).ok();
        // What is there has to be right.
        fn right<T>(there: bool, value: Option<T>) -> Option<Option<T>> {
            (there == value.is_some()).then_some(value)
        }
        Some(Self {
            entry: text("entry").filter(|entry| is_library_id(entry))?.to_owned(),
            version: version("version")?,
            by: text("by").filter(|by| units(by) <= 120)?.to_owned(),
            project: right(object.contains_key("project"), version("project"))?,
            lang: right(object.contains_key("lang"), text("lang").and_then(|lang| lang.parse().ok()))?,
            hash: right(object.contains_key("hash"), text("hash").filter(|hash| is_hash(hash)).map(str::to_owned))?,
        })
    }
}

fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(is_hex)
}

fn is_hex(b: u8) -> bool {
    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
}

/// The id of an entry of the library (`le_…`), a starter (`st_<name>`) or an idea of a gallery (`gi_<gallery>_<name>`).
fn is_library_id(id: &str) -> bool {
    if let Some(entry) = id.strip_prefix("le_") {
        return entry.len() == 12 && entry.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    }
    if let Some(name) = id.strip_prefix("st_") {
        return TileName::try_from(name).is_ok();
    }
    let Some((gallery, name)) = id.strip_prefix("gi_").and_then(|idea| idea.split_once('_')) else { return false };
    let numbered = gallery.strip_prefix('g').is_some_and(|number| number.len() == 10 && number.bytes().all(is_hex));
    (gallery == "product" || numbered) && TileName::try_from(name).is_ok()
}

fn is_widget(kind: &Kind) -> bool {
    *kind == Kind::Widget
}

#[cfg(test)]
pub(super) mod tests {
    use serde_json::json;

    use super::*;

    const FILE: &str = "widgets/a/widget.json";

    #[test]
    fn a_host_is_typed_as_an_embed_names_it() {
        for (typed, host) in
            [("radio.example", "radio.example"), (" Radio.Example:443 ", "radio.example"), ("localhost:8443", "localhost:8443"), ("a.b-c.example", "a.b-c.example")]
        {
            assert_eq!(Embed::typed_host(typed).as_deref(), Some(host));
            assert_eq!(embed_host(&format!("https://{typed}/live", typed = trim(typed))).as_deref(), Some(host));
        }
        let long = format!("{}.example", "a".repeat(64));
        for typed in [
            "",
            "https://radio.example",
            "radio.example/live",
            "*.example",
            "a..b",
            "-a.example",
            "a.example:",
            "a.example:123456",
            "a.example:80:80",
            "a_b.example",
            "ä.example",
            &long,
        ] {
            assert_eq!(Embed::typed_host(typed), None, "{typed}");
        }
    }

    /// The tile of a widget.json, and what is wrong with it; `more` is said besides a title.
    pub(crate) fn read(more: Value) -> (Option<Manifest>, Vec<String>) {
        let mut file = json!({ "title": "Meter readings" });
        file.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let mut problems = Problems::default();
        let manifest = Manifest::read(&file.to_string(), FILE, &mut problems);
        (manifest, problems.list().into_iter().map(|problem| problem.message).collect())
    }

    /// The tile of a file in which everything is right.
    pub(crate) fn right(more: Value) -> Manifest {
        let (manifest, problems) = read(more);
        assert_eq!(problems, [""; 0]);
        manifest.unwrap()
    }

    /// What is said of a file, whose tile is shown all the same.
    pub(crate) fn said(more: Value) -> Vec<String> {
        let (manifest, problems) = read(more);
        assert!(manifest.is_some(), "{problems:?}");
        problems
    }

    /// What is said of a file that makes no tile.
    fn refused(more: Value) -> Vec<String> {
        let (manifest, problems) = read(more);
        assert_eq!(manifest, None);
        problems
    }

    #[test]
    fn a_title_is_enough_and_the_rest_has_a_value_of_its_own() {
        let sizes = [
            (json!({}), 4, 3),
            (json!({ "kind": "site", "site": "club" }), 12, 8),
            (json!({ "kind": "memory" }), 4, 4),
            (json!({ "kind": "script", "refresh": { "command": "./a.py", "every": "1h" } }), 4, 3),
            (json!({ "size": { "w": 12, "h": 48 } }), 12, 48),
        ];
        for (more, w, h) in sizes {
            assert_eq!(right(more).size, Size { w, h });
        }
        let plain = right(json!({ "title": "  Shopping  ", "$note": "mine" }));
        assert_eq!(serde_json::to_value(plain).unwrap(), json!({ "version": 1, "title": "Shopping", "size": { "w": 4, "h": 3 }, "dataVersion": 1 }));
    }

    #[test]
    fn a_file_that_makes_no_tile_says_everything_that_has_to_change() {
        let wrong = json!({
            "version": 2, "title": " ", "description": "x".repeat(501), "size": { "w": 13, "h": 0.5 }, "dataVersion": 0, "refresh": { "command": "", "every": "soon" },
            "kind": "page", "site": "My", "embed": { "url": "http://example.org/" }, "project": "public",
        });
        let every = [
            "version must be 1",
            "title must not be empty",
            "description must be at most 500 characters",
            "size.w must be at most 12",
            "size.h must be an integer",
            "dataVersion must be at least 1",
            "refresh.command must not be empty",
            "refresh.every must be a number followed by m, h or d, at least 1m (e.g. \"15m\")",
            "kind must be \"widget\", \"embed\", \"site\", \"memory\" or \"script\"",
            "site must be the name of a folder under sites/: lowercase letters, digits and hyphens, at most 40 characters",
            "embed.url must be an https address such as \"https://example.org/\"",
            "project must be the name of a project of the workspace (lower-case letters, digits and _, starting with a letter, at most 32 characters)",
        ];
        assert_eq!(refused(wrong), every);
        let missing = json!({ "title": null, "size": {}, "refresh": {}, "embed": {} });
        let every = ["title must be a string", "size.w is required", "size.h is required", "refresh.command is required", "refresh.every is required", "embed.url is required"];
        assert_eq!(refused(missing), every);
        let mut problems = Problems::default();
        assert_eq!(Manifest::read("[]", FILE, &mut problems), None);
        assert_eq!(Manifest::read("{", FILE, &mut problems), None);
        let codes: Vec<_> = problems.list().into_iter().map(|problem| problem.message_said.unwrap().code).collect();
        assert_eq!(codes, ["problem.not_object", "problem.invalid_json"]);
    }

    #[test]
    fn a_kind_has_what_it_needs_and_nothing_of_another() {
        let script = json!({ "command": "./a.mjs", "every": "1h" });
        for kind in ["embed", "site", "script"] {
            assert_eq!(refused(json!({ "kind": kind })).len(), 1, "{kind}");
        }
        let everything = |kind: &str| {
            json!({
                "kind": kind, "embed": { "url": "https://example.org/" }, "site": "club", "refresh": script, "connect": { "command": "./c" }, "queries": {}, "jobs": {}, "people": true,
                "setup": [], "runsAt": "home", "dataVersion": 7,
            })
        };
        let ignored = [("embed", 7, 7), ("site", 5, 1), ("memory", 4, 1), ("script", 3, 1)];
        for (kind, remarks, data_version) in ignored {
            let (manifest, problems) = read(everything(kind));
            let manifest = manifest.unwrap();
            assert_eq!((problems.len(), manifest.data_version), (remarks, data_version), "{kind}: {problems:#?}");
            assert_eq!((manifest.embed.is_some(), manifest.site.is_some(), manifest.refresh.is_some()), (kind == "embed", kind == "site", kind == "script"));
            assert!(!manifest.people && manifest.connect.is_none() && manifest.runs_at.is_none());
        }
    }

    #[test]
    fn an_embed_has_an_https_address_with_a_name() {
        let embed = |url: &str| read(json!({ "kind": "embed", "embed": { "url": url } })).0.and_then(|manifest| manifest.embed);
        for (url, host) in [("https://example.org/a?b", "example.org"), ("https://EXAMPLE.org:443", "example.org"), ("https://a.example.org:8443/", "a.example.org:8443")] {
            let embed = embed(url).unwrap();
            assert_eq!((&*embed.url, &*embed.host()), (url, host));
        }
        for url in ["http://example.org/", "https://anna:secret@example.org/", "https://[::1]/", "https://a_b.org/", "https://a..b/", "//example.org", "javascript:alert(1)", ""] {
            assert_eq!(embed(url), None, "{url}");
        }
    }

    #[test]
    fn a_tile_has_words_in_each_language_or_its_own() {
        let de = json!({ "title": " Einkaufen ", "connect": "Laden verbinden", "steps": { "shop": "Beim Laden anmelden" } });
        let tile = right(json!({ "title": "Shopping", "description": "What to buy.", "de": de, "en": {} }));
        assert_eq!((tile.title_in(Language::De), tile.title_in(Language::En)), ("Einkaufen", "Shopping"));
        assert_eq!((tile.description_in(Language::De), &tile.en), (Some("What to buy."), &None));
        assert_eq!(serde_json::to_value(&tile.de).unwrap()["steps"], json!({ "shop": "Beim Laden anmelden" }));
        let wrong = json!({ "en": "Shopping", "de": { "title": "", "description": "x".repeat(501), "steps": { "Bad Id": "x" }, "colour": "red", "connect": "Verbinden" } });
        let every = [
            "en must be { \"title\", \"description\", \"connect\", \"steps\" }, the tile's words in English; it is ignored",
            "de.colour is not a known field and is ignored",
            "de.title must be a text of 1 to 80 characters; it is ignored",
            "de.description must be a text of 1 to 500 characters; it is ignored",
            "de.steps must give each step of \"setup\" a title of 1 to 80 characters, by its id; it is ignored",
        ];
        assert_eq!(said(wrong), every);
    }

    #[test]
    fn a_tile_says_in_one_line_what_the_assistant_can_put_into_it() {
        let longest = "🗓".repeat(160);
        for takes in ["A photo of a meter, or the reading as a number", &longest] {
            assert_eq!(right(json!({ "takes": takes })).takes.as_deref(), Some(takes));
        }
        for takes in [json!("two\nlines"), json!("x".repeat(161)), json!(" "), json!(7), json!(["a photo"]), json!(null), json!("a \u{202e} turned line")] {
            assert_eq!(said(json!({ "takes": takes })).len(), 1, "{takes}");
        }
    }

    #[test]
    fn a_tile_of_any_kind_may_open_wide() {
        for kind in ["widget", "embed", "site", "script"] {
            let tile = json!({
                "kind": kind, "opens": "wide", "embed": { "url": "https://example.org/" }, "site": "club", "refresh": { "command": "./a.mjs", "every": "1h" },
            });
            assert_eq!(read(tile).0.unwrap().opens, Some(Opens::Wide), "{kind}");
        }
        assert_eq!(right(json!({})).opens, None);
        for opens in [json!("full"), json!(true), json!(null)] {
            let (tile, problems) = read(json!({ "opens": opens }));
            assert_eq!((tile.unwrap().opens, problems.len()), (None, 1), "{opens}");
        }
    }

    #[test]
    fn a_tile_comes_from_a_source_or_from_an_entry() {
        let hash = "0a".repeat(32);
        for entry in ["le_abcdefABC_-1", "st_shopping", "gi_product_plan", "gi_g0123abcdef_club-page"] {
            let tile = right(json!({ "from": { "entry": entry, "version": 3, "by": "Mira", "project": 2, "lang": "de", "hash": hash } }));
            assert_eq!((tile.from.unwrap().entry, tile.published), (entry.into(), None));
        }
        assert_eq!(&*right(json!({ "from": { "source": "ci", "version": "1.0" } })).published.unwrap().source, "ci");
        let wrong = [
            json!("ci"),
            json!({ "source": "CI", "version": "1.0" }),
            json!({ "entry": "le_short", "version": 1, "by": "" }),
            json!({ "entry": "gi_g0123_x", "version": 1, "by": "" }),
            json!({ "entry": "st_a", "version": 0, "by": "" }),
            json!({ "entry": "st_a", "version": 1 }),
            json!({ "entry": "st_a", "version": 1, "by": "", "lang": "fr" }),
            json!({ "entry": "st_a", "version": 1, "by": "", "hash": "0A" }),
            json!({ "entry": "st_a", "version": 1, "by": "", "note": "" }),
        ];
        for from in wrong {
            assert_eq!(said(json!({ "from": from })).len(), 1, "{from}");
        }
    }

    #[test]
    fn others_learn_what_a_tile_shows_and_not_how_it_is_made() {
        let tile = right(json!({
            "description": "Of the meter", "opens": "wide", "dataVersion": 2, "people": true, "project": "home", "takes": "A number", "refresh": { "command": "./a.mjs --as anna", "every": "1h", "secrets": ["KEY"] },
            "connect": { "command": "./c.mjs" }, "setup": [{ "id": "a", "title": "Sign in", "does": "connect" }], "jobs": { "all": { "command": "./j", "title": "All" } },
            "from": { "source": "ci", "version": "1" }, "de": { "title": "Zähler", "connect": "Verbinden" }, "en": { "steps": { "a": "Sign in" } },
        }));
        let told = json!({ "version": 1, "title": "Meter readings", "size": { "w": 4, "h": 3 }, "opens": "wide", "dataVersion": 2, "description": "Of the meter", "de": { "title": "Zähler" } });
        assert_eq!(serde_json::to_value(tile.for_others()).unwrap(), told);
        let site = right(json!({ "kind": "site", "site": "club" }));
        assert_eq!(site.for_others(), site);
        let embed = right(json!({ "kind": "embed", "embed": { "url": "https://example.org/" } }));
        assert_eq!(embed.for_others(), embed);
        assert_eq!(right(json!({ "kind": "memory" })).for_others().kind, Kind::Widget);
    }
}
