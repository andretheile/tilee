//! What somebody's program publishes from outside, as it sent it: a tile, whole, or the beginning of a site. A tile is a
//! page and a `widget.json` and nothing else, so nothing of it runs in the workspace that it goes to.
//!
//! `tools/publish/check.mjs` is the same check for whoever publishes, and both are held to the cases in
//! `docs/test-vectors/publish.json`.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_rules::json::{self, parse, stringify, stringify_indented};
use tilee_rules::manifest::Manifest;
use tilee_rules::names::{PublishedFrom, SourceVersion, TileName};
use tilee_rules::passed_files::PUBLISHED_MAX_BYTES;
use tilee_rules::said::Sentence;
use tilee_rules::site;
use tilee_rules::taken::{File, MANIFEST, PAGE};
use tilee_rules::text::first_units;

use crate::copy::{hides_in, read_manifest, shows_elsewhere};
use crate::private::private_lines;
use crate::problem::{MOST, Problem, Reason, shown_name};

/// A tile as the workspace gets it.
#[derive(Clone, Debug, PartialEq)]
pub struct Tile {
    /// The page as it was sent, and a `widget.json` that was written anew from what was understood, with who published it.
    pub files: [File; 2],
    /// What it is to hold from now on, if that was sent too.
    pub data: Option<Value>,
    pub version: SourceVersion,
}

/// The beginning of a site as the workspace gets it. Its files come after it, one after the other.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Site {
    /// The first line, with a `site.json` that was written anew.
    pub header: String,
    pub files: usize,
    /// Of all its files together.
    pub bytes: u64,
    pub version: SourceVersion,
}

/// Why something is not published, for whoever wrote the program that sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refused {
    pub why: Why,
    pub code: &'static str,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Why {
    /// It is not of the form that a publish has.
    Form,
    /// There is too much of it.
    Size,
    /// These are wrong with the tile.
    Tile(Vec<Problem>),
}

impl Refused {
    fn form(code: &'static str, message: impl Into<String>) -> Self {
        Self { why: Why::Form, code, message: message.into() }
    }

    fn size(code: &'static str, message: impl Into<String>) -> Self {
        Self { why: Why::Size, code, message: message.into() }
    }
}

const VERSION: &str = "version is required: your own word for this state, such as a commit, at most 80 letters, digits and . _ + : @ / -, starting with a letter or a digit";

/// Reads and checks a tile that `source` publishes: `{ "files": { "index.html", "widget.json" }, "data"?, "version" }`.
pub fn published_tile(body: &[u8], source: &TileName) -> Result<Tile, Refused> {
    const FORM: &str = "{ \"files\": { \"index.html\", \"widget.json\" }, \"data\", \"version\" }";
    let bad = |message: String| Err(Refused::form("invalid_body", message));
    let Some(text) = text_of(body) else { return bad("the body must be JSON in UTF-8".into()) };
    let Ok(sent) = parse(text) else { return Err(Refused::form("invalid_json", format!("the body must be JSON: {FORM}"))) };
    let Value::Object(mut sent) = sent else { return bad(format!("the body must be {FORM}")) };
    if let Some(other) = other_field(&sent, &["files", "data", "version"]) {
        return bad(format!("the body has \"{other}\", which a publish does not have: only \"files\", \"data\" and \"version\""));
    }
    let version = version(&sent)?;
    let Some(Value::Object(files)) = sent.remove("files") else {
        return bad("files must be an object: { \"index.html\": \"<the page>\", \"widget.json\": \"<the manifest>\" }".into());
    };
    let mut problems = Vec::new();
    let (mut page, mut manifest) = (None, None);
    for (name, content) in files {
        let shown = named(&name);
        let Value::String(content) = content else { return bad(format!("files[\"{}\"] must be the file's text", first_units(&shown, 40))) };
        if content.len() > PUBLISHED_MAX_BYTES {
            return Err(Refused::size("file_too_large", format!("{} is larger than 1 MB", first_units(&shown, 40))));
        }
        match name.as_str() {
            PAGE => page = Some(File { path: name, content }),
            MANIFEST => manifest = Some(File { path: name, content }),
            _ => problems.push(fault(
                &shown,
                Reason::NotAllowed,
                "Only index.html and widget.json are published: a widget published from outside has no scripts and no other files.",
            )),
        }
    }
    let data = sent.remove("data");
    if data.as_ref().is_some_and(|data| stringify(data).len() > PUBLISHED_MAX_BYTES) {
        return Err(Refused::size("data_too_large", "data may have at most 1 MB of JSON"));
    }

    let missing = |file| fault(file, Reason::Missing, "This file is missing: a published widget is index.html and widget.json.");
    problems.extend(page.is_none().then(|| missing(PAGE)));
    problems.extend(manifest.is_none().then(|| missing(MANIFEST)));
    let (described, wrong) = manifest.as_ref().map(|manifest| read(&manifest.content)).unwrap_or_default();
    problems.extend(wrong);
    let files: Vec<_> = page.into_iter().chain(manifest).collect();
    // These are not for a person at a board, so the page has no words of its own for them.
    problems.extend(private_lines(&files, &Value::Null).into_iter().map(|problem| Problem { said: None, ..problem }));
    if let (Ok([page, _]), Some(described), true) = (<[File; 2]>::try_from(files), described, problems.is_empty()) {
        let from = PublishedFrom { source: source.clone(), version: version.clone() };
        let manifest = File { path: MANIFEST.into(), content: written(&described, &from) };
        return Ok(Tile { files: [page, manifest], data, version });
    }
    problems.truncate(MOST);
    let count = problems.len();
    let message = format!("the widget cannot be published as it is: {count} problem{}", if count == 1 { "" } else { "s" });
    Err(Refused { why: Why::Tile(problems), code: "not_publishable", message })
}

/// The fields of `widget.json` that a published tile never has, whatever is in them, with why.
const NEVER: [(&[&str], Reason, &str); 5] = [
    (&["jobs"], Reason::Jobs, "A published widget has no jobs: they would run in the workspace."),
    (&["queries"], Reason::Queries, "A published widget has no queries: they would read the workspace's database."),
    (
        &["refresh", "connect", "intake", "actions"],
        Reason::Script,
        "A published widget has no script that refreshes it, connects it, reads files or does what its buttons say: nothing of it runs in the workspace, and it gets no secret.",
    ),
    (&["from"], Reason::From, "Leave \"from\" out: the hub writes it, with the source and its version."),
    (&["project"], Reason::Project, "A published widget names no project: nothing of a workspace's project is published."),
];

/// The tile that a `widget.json` describes, and what is wrong with that for a published one.
fn read(text: &str) -> (Option<Manifest>, Vec<Problem>) {
    let value = match parse(text) {
        Ok(value) => value,
        Err(error) => {
            let line = Some(error.line()).filter(|line| *line > 0);
            return (None, vec![Problem { line, ..fault(MANIFEST, Reason::InvalidJson, &format!("widget.json is not valid JSON: {error}")) }]);
        }
    };
    let not_accepted = |why: Sentence| fault(MANIFEST, Reason::WidgetJson, &format!("widget.json is not accepted as it is: {}", why.text));
    let Value::Object(mut fields) = value else {
        let (manifest, wrong) = read_manifest(&value);
        return (manifest, wrong.into_iter().map(not_accepted).collect());
    };
    let mut problems = Vec::new();
    let elsewhere = shows_elsewhere(&fields);
    if let Some(reason) = elsewhere {
        let why = match reason {
            Reason::Site => "A site is published at /api/publish/sites/<name>, never as a widget.",
            Reason::Embed => "An embed cannot be published: a published widget is a page of its own.",
            Reason::Memory => "A tile of what the assistant knows cannot be published: a published widget is a page of its own.",
            _ => "A tile of a person's own script cannot be published: a published widget is a page of its own.",
        };
        problems.push(fault(MANIFEST, reason, why));
    }
    for (names, reason, why) in NEVER {
        if names.iter().any(|name| fields.contains_key(*name)) {
            problems.push(fault(MANIFEST, reason, why));
        }
    }
    if hides_in(&fields, "title") || hides_in(&fields, "description") {
        problems.push(fault(MANIFEST, Reason::ControlCharacters, "The title or the description has a control character or one that changes the direction of text."));
    }
    // How a field is written does not matter where it may not be at all.
    let gone = NEVER.iter().flat_map(|(names, ..)| *names).chain(&["embed", "site"]).chain(elsewhere.map(|_| &"kind"));
    for name in gone {
        fields.shift_remove(*name);
    }
    let (manifest, wrong) = read_manifest(&Value::Object(fields));
    (manifest, wrong.into_iter().map(not_accepted).chain(problems).collect())
}

/// A published tile's `widget.json` as the workspace keeps it: what was understood of the one that came, and never its text.
fn written(manifest: &Manifest, from: &PublishedFrom) -> String {
    let mut kept = manifest.for_others();
    kept.people = manifest.people;
    let mut kept = json!(kept);
    kept["from"] = json!(from);
    format!("{}\n", stringify_indented(&kept))
}

/// Reads and checks the first line of a site that `source` publishes:
/// `{ "version", "site": "<the text of site.json>", "files": [{ "path", "size" }] }`.
pub fn published_site(line: &[u8], source: &TileName) -> Result<Site, Refused> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Listed {
        path: String,
        size: u64,
    }
    let bad = |message: String| Err(Refused::form("invalid_body", message));
    let Some(Ok(sent)) = text_of(line).map(parse) else {
        return bad("the body starts with one line of JSON: { \"version\", \"site\", \"files\": [{ \"path\", \"size\" }] }, then the files' bytes in that order".into());
    };
    let Value::Object(sent) = sent else { return bad("the first line must be { \"version\", \"site\", \"files\": [{ \"path\", \"size\" }] }".into()) };
    if let Some(other) = other_field(&sent, &["version", "site", "files"]) {
        return bad(format!("the first line has \"{other}\", which a publish does not have: only \"version\", \"site\" and \"files\""));
    }
    let version = version(&sent)?;
    let Some(manifest) = sent.get("site").and_then(Value::as_str) else { return bad("site must be the text of site.json".into()) };
    let Some(files) = sent.get("files").and_then(Value::as_array) else { return bad("files must be a list of { \"path\", \"size\" }".into()) };
    let mut listed = Vec::new();
    // One more than there may be, which the rules of a site refuse.
    for (at, file) in files.iter().enumerate().take(site::FILES_MAX + 1) {
        match Listed::deserialize(file) {
            Ok(file) => listed.push(file),
            Err(_) => return bad(format!("files[{at}] must be {{ \"path\", \"size\" }}")),
        }
    }
    // Agents that write code take such a file for what they are to do (CLAUDE.md, AGENTS.md).
    if let Some(file) = listed.iter().find(|file| file.path.to_ascii_lowercase().ends_with(".md")) {
        let message = format!(
            "{}: a published site holds no Markdown file (.md), whatever its name, because coding agents take such files for their instructions; publish its text as .txt or .html, or leave it out",
            stringify(&json!(named(&file.path)))
        );
        return Err(Refused::form("invalid_kind", message));
    }
    if let Ok(Value::Object(fields)) = parse(manifest.strip_prefix('\u{feff}').unwrap_or(manifest)) {
        if fields.contains_key("from") {
            return Err(Refused::form("invalid_site", "site.json: leave \"from\" out; the hub writes it, with the source and its version"));
        }
        if let Some(other) = other_field(&fields, &["version", "title", "description", "entry"]) {
            let message =
                format!("site.json: \"{other}\" is not a field of a published site.json, which has \"version\", \"title\", \"description\" and \"entry\" and nothing else");
            return Err(Refused::form("invalid_site", message));
        }
    }
    let read = site::Site::read(listed.iter().map(|file| (file.path.as_str(), file.size)), Some(manifest)).map_err(|fault| Refused {
        why: if fault.is_size() { Why::Size } else { Why::Form },
        code: fault.code(),
        message: fault.to_string(),
    })?;
    let mut manifest = read.manifest;
    manifest.from = Some(PublishedFrom { source: source.clone(), version: version.clone() });
    let manifest = format!("{}\n", stringify_indented(&json!(manifest)));
    let bytes = listed.iter().map(|file| file.size).sum();
    let header = stringify(&json!({ "version": version, "site": manifest, "files": files }));
    Ok(Site { header, files: listed.len(), bytes, version })
}

fn text_of(bytes: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(bytes).ok()?;
    Some(text.strip_prefix('\u{feff}').unwrap_or(text))
}

fn version(sent: &Map<String, Value>) -> Result<SourceVersion, Refused> {
    let version = sent.get("version").and_then(Value::as_str).and_then(|version| version.try_into().ok());
    version.ok_or_else(|| Refused::form("invalid_version", VERSION))
}

/// The first field that is not one of these, as a message names it.
fn other_field(sent: &Map<String, Value>, known: &[&str]) -> Option<String> {
    let (name, _) = json::entries(sent).find(|(name, _)| !known.contains(&name.as_str()))?;
    Some(first_units(&named(name), 40).to_owned())
}

fn named(name: &str) -> String {
    let name = shown_name(name);
    if name.is_empty() { "?".into() } else { name }
}

fn fault(file: &str, reason: Reason, message: &str) -> Problem {
    Problem::new(file, None, reason, Sentence::plain(message))
}

#[cfg(test)]
mod tests;
