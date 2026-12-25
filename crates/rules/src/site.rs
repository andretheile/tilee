//! A site of an account: a folder `sites/<name>/` of files as they are served, with `site.json` beside them that
//! says what the site is. A workspace checks a folder by these rules before it sends it, and the hub checks what
//! it gets and serves by the same ones.
//!
//! What kind a file is, and so the type it is served as, its name's ending says alone, and never what it holds.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::json;
use crate::names::PublishedFrom;
use crate::text::{first_units, spaced, trim, units};

/// Sites that an account may have.
pub const SITES_MAX: usize = 5;
pub const FILES_MAX: usize = 500;
pub const FILE_MAX_BYTES: u64 = 1024 * 1024;
/// Of a site's files together.
pub const MAX_BYTES: u64 = 16 * 1024 * 1024;
/// The name of what says what the site is. It is read, and never served.
pub const MANIFEST: &str = "site.json";
pub(crate) const MANIFEST_MAX_BYTES: usize = 16 * 1024;

const PATH_MAX: usize = 200;
const FOLDERS_MAX: usize = 10;
const PAGE: &str = "text/html; charset=utf-8";
/// The kinds of file a browser needs, by the ending of a name, with what each is served as.
const TYPES: [(&str, &str); 20] = [
    ("html", PAGE),
    ("htm", PAGE),
    ("js", "text/javascript; charset=utf-8"),
    ("mjs", "text/javascript; charset=utf-8"),
    ("css", "text/css; charset=utf-8"),
    ("json", "application/json; charset=utf-8"),
    // A source map is JSON too.
    ("map", "application/json; charset=utf-8"),
    ("txt", "text/plain; charset=utf-8"),
    ("csv", "text/csv; charset=utf-8"),
    ("md", "text/markdown; charset=utf-8"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
    ("svg", "image/svg+xml"),
    ("ico", "image/x-icon"),
    ("woff", "font/woff"),
    ("woff2", "font/woff2"),
    ("webmanifest", "application/manifest+json; charset=utf-8"),
];

/// What `site.json` says.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Manifest {
    version: u8,
    pub title: String,
    /// The page that the site's own address opens, one of its files.
    pub entry: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Who published the site, when it came from outside.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<PublishedFrom>,
}

/// A site that may be kept and served.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Site {
    pub manifest: Manifest,
    /// What `site.json` says that is ignored, for whoever built the site.
    pub warnings: Vec<String>,
}

/// Why a site is not taken.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Fault {
    #[error("{MANIFEST} has at most 16 KB")]
    LargeManifest,
    #[error("a site has at most {FILES_MAX} files; this one has {0}")]
    TooMany(usize),
    /// A file or a folder on its way whose name starts with a dot.
    #[error("{} starts with a dot, and a site has no such file", shown(.0))]
    Hidden(String),
    #[error("{} is of a kind a site may not have ({})", shown(.0), endings())]
    Kind(String),
    #[error("{} is not a path of a site: letters, digits and . _ - ~ @ + in at most {FOLDERS_MAX} folders, {PATH_MAX} characters", shown(.0))]
    Path(String),
    #[error("{} is there twice", shown(.0))]
    Twice(String),
    #[error("{} has {size} bytes; a file of a site has at most 1 MB", shown(.path))]
    Large { path: String, size: u64 },
    /// `file` is the folder in which `inside` lies.
    #[error("{} lies in a folder {}", json::quoted(.inside), if .file == MANIFEST { format!("{MANIFEST}, which is the site's manifest beside its files") } else { format!("{}, which is a file of the site too; a name is a file or a folder, not both", json::quoted(.file)) })]
    FileAndFolder { file: String, inside: String },
    #[error("the site has {0} bytes; a site has at most 16 MB")]
    TooMuch(u64),
    #[error("a site needs a {MANIFEST} beside its files")]
    NoManifest,
    /// What is wrong with `site.json`, to be read after its name.
    #[error("{MANIFEST} {0}")]
    Manifest(String),
    #[error("{MANIFEST} names \"{0}\" as its entry, which is not a file of the site")]
    NoEntry(String),
}

impl Fault {
    /// Its code in the hub's answer.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooMany(_) => "too_many_files",
            Self::Hidden(_) | Self::Path(_) | Self::Twice(_) | Self::FileAndFolder { .. } => "invalid_path",
            Self::Kind(_) => "invalid_kind",
            Self::Large { .. } => "file_too_large",
            Self::TooMuch(_) => "site_too_large",
            Self::LargeManifest | Self::NoManifest | Self::Manifest(_) | Self::NoEntry(_) => "invalid_site",
        }
    }

    /// Whether there is only too much of something that would be taken otherwise.
    pub fn is_size(&self) -> bool {
        matches!(self, Self::LargeManifest | Self::TooMany(_) | Self::Large { .. } | Self::TooMuch(_))
    }
}

fn shown(path: &str) -> String {
    json::quoted(first_units(path, 200))
}

/// The endings of the names that a site's files may have.
pub fn endings() -> String {
    TYPES.map(|(ending, _)| ending).join(", ")
}

impl Site {
    /// A whole site: its files with their sizes, without `site.json`, and the text of that.
    pub fn read<'a>(files: impl IntoIterator<Item = (&'a str, u64), IntoIter: ExactSizeIterator>, manifest: Option<&str>) -> Result<Self, Fault> {
        let files = files.into_iter();
        if manifest.is_some_and(|text| text.len() > MANIFEST_MAX_BYTES) {
            return Err(Fault::LargeManifest);
        }
        if files.len() > FILES_MAX {
            return Err(Fault::TooMany(files.len()));
        }
        let mut paths = Vec::new();
        let mut seen = HashSet::new();
        let mut total = 0;
        for (path, size) in files {
            check_path(path)?;
            if !seen.insert(path) {
                return Err(Fault::Twice(path.to_owned()));
            }
            if size > FILE_MAX_BYTES {
                return Err(Fault::Large { path: path.to_owned(), size });
            }
            total += size;
            paths.push(path);
        }
        // Each path alone is fine, but one may lie inside another as if that were a folder. No file system holds
        // the two.
        for path in paths {
            let folders = path.match_indices('/').map(|(at, _)| &path[..at]);
            if let Some(file) = folders.into_iter().find(|folder| *folder == MANIFEST || seen.contains(folder)) {
                return Err(Fault::FileAndFolder { file: file.to_owned(), inside: path.to_owned() });
            }
        }
        if total > MAX_BYTES {
            return Err(Fault::TooMuch(total));
        }
        let site = Self::from_manifest(manifest.ok_or(Fault::NoManifest)?).map_err(Fault::Manifest)?;
        if !seen.contains(site.manifest.entry.as_str()) {
            return Err(Fault::NoEntry(site.manifest.entry));
        }
        Ok(site)
    }

    fn from_manifest(text: &str) -> Result<Self, String> {
        let raw = json::parse(text.strip_prefix('\u{feff}').unwrap_or(text)).map_err(|error| format!("is not valid JSON: {error}"))?;
        let raw = raw.as_object().ok_or("must be a JSON object { \"version\": 1, \"title\", \"description\", \"entry\" }")?;
        let known = |key: &str| ["version", "title", "description", "entry", "from"].contains(&key);
        let unknown = json::entries(raw).filter(|(key, _)| !known(key)).take(10);
        let mut warnings: Vec<_> = unknown.map(|(key, _)| format!("{} is not a known field and is ignored", first_units(key, 80))).collect();
        if let Some(version) = raw.get("version").filter(|version| json::whole(version) != Some(1)) {
            return Err(format!("version must be 1, found {}", first_units(&json::stringify(version), 40)));
        }
        let title = raw.get("title").and_then(Value::as_str).map(trim).filter(|title| !title.is_empty()).ok_or("title is required: a short name of the site")?;
        let title = spaced(title, |c| c.is_ascii_control());
        if units(&title) > 80 {
            return Err("title must be at most 80 characters".into());
        }
        let description = match raw.get("description") {
            None => None,
            Some(Value::String(text)) if units(text) <= 500 => Some(trim(text)).filter(|text| !text.is_empty()).map(str::to_owned),
            Some(_) => return Err("description must be a text of at most 500 characters".into()),
        };
        let entry = raw.get("entry").map_or(Some("index.html"), Value::as_str).filter(|entry| content_type(entry) == Some(PAGE));
        let entry = entry.ok_or("entry must be the path of a page of the site, such as \"index.html\"")?.to_owned();
        let from = raw.get("from").map(PublishedFrom::deserialize);
        if let Some(Err(_)) = from {
            warnings.push("from must be { \"source\": \"<name>\", \"version\": \"<word>\" }, as a publish writes it; it is ignored".into());
        }
        Ok(Self { manifest: Manifest { version: 1, title, entry, description, from: from.and_then(Result::ok) }, warnings })
    }
}

/// What a file at this path of a site is served as; `None` where a site has no such file.
pub fn content_type(path: &str) -> Option<&'static str> {
    check_path(path).ok()
}

/// Whether a path is one that a site's file may have, with the type it is served as.
fn check_path(path: &str) -> Result<&'static str, Fault> {
    let no_path = || Fault::Path(path.to_owned());
    if units(path) > PATH_MAX || path.split('/').count() > FOLDERS_MAX + 1 {
        return Err(no_path());
    }
    for part in path.split('/') {
        if part.starts_with('.') {
            return Err(Fault::Hidden(path.to_owned()));
        }
        if !(1..=100).contains(&part.len()) || !part.bytes().all(|c| c.is_ascii_alphanumeric() || b"._~@+-".contains(&c)) {
            return Err(no_path());
        }
    }
    if path == MANIFEST {
        return Err(no_path());
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase());
    TYPES.iter().find(|(known, _)| ending.as_deref() == Some(known)).map(|(_, kind)| *kind).ok_or_else(|| Fault::Kind(path.to_owned()))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const FILES: [(&str, u64); 3] = [("index.html", 10), ("assets/font.woff2", 20), ("data.json", 5)];

    fn read(more: &[(&str, u64)], manifest: Option<&str>) -> Result<Site, Fault> {
        Site::read([&FILES, more].concat(), manifest)
    }

    fn manifest() -> String {
        json!({ "version": 1, "title": "Budget" }).to_string()
    }

    #[test]
    fn a_file_has_a_plain_path_and_a_kind_that_a_browser_needs() {
        for path in ["index.html", "a/b/c.js", "assets/x-Y1__BW9A.js", "font.WOFF2", "robots.txt", "m.webmanifest", "data/site.json", &format!("{}x.js", "a/".repeat(10))] {
            assert!(content_type(path).is_some(), "{path}");
        }
        for path in [
            "",
            "site.json",
            "a//b.js",
            "/a.js",
            "a b.js",
            "a%20b.js",
            "ü.js",
            "a\\b.js",
            &format!("{}x.js", "a/".repeat(11)),
            &format!("{}.js", "a".repeat(101)),
            &format!("{}.js", "a/".repeat(99)),
        ] {
            assert_eq!(check_path(path), Err(Fault::Path(path.to_owned())), "{path}");
        }
        for path in [".env", "a/.git/x.js", "../x.js"] {
            assert_eq!(check_path(path), Err(Fault::Hidden(path.to_owned())), "{path}");
        }
        for path in ["x.exe", "x", "x.", "x.wasm", "x.tar.gz"] {
            assert_eq!(check_path(path), Err(Fault::Kind(path.to_owned())), "{path}");
        }
        assert_eq!(content_type("a/B.HTML"), Some("text/html; charset=utf-8"));
    }

    #[test]
    fn a_site_is_refused_whole_with_the_reason() {
        let manifest = manifest();
        let many: Vec<_> = (0..FILES_MAX).map(|n| format!("f{n}.txt")).collect();
        let many: Vec<_> = many.iter().map(|path| (path.as_str(), 1)).collect();
        let large: Vec<_> = (0..16).map(|n| format!("f{n}.js")).collect();
        let large: Vec<_> = large.iter().map(|path| (path.as_str(), FILE_MAX_BYTES)).collect();
        for (more, code, is_size, says) in [
            (&[("tool.exe", 1)][..], "invalid_kind", false, "\"tool.exe\" is of a kind a site may not have (html, htm, js,"),
            (&[(".env.json", 1)], "invalid_path", false, "\".env.json\" starts with a dot, and a site has no such file"),
            (&[("a\\b.js", 1)], "invalid_path", false, "\"a\\\\b.js\" is not a path of a site: letters, digits and . _ - ~ @ + in at most 10 folders, 200 characters"),
            (&[("index.html", 1)], "invalid_path", false, "\"index.html\" is there twice"),
            (
                &[("data.json/x.json", 1)],
                "invalid_path",
                false,
                "\"data.json/x.json\" lies in a folder \"data.json\", which is a file of the site too; a name is a file or a folder, not both",
            ),
            (&[("site.json/x.html", 1)], "invalid_path", false, "\"site.json/x.html\" lies in a folder site.json, which is the site's manifest beside its files"),
            (&[("big.js", FILE_MAX_BYTES + 1)], "file_too_large", true, "\"big.js\" has 1048577 bytes; a file of a site has at most 1 MB"),
            (&many, "too_many_files", true, "a site has at most 500 files; this one has 503"),
            (&large, "site_too_large", true, "the site has 16777251 bytes; a site has at most 16 MB"),
        ] {
            let fault = read(more, Some(&manifest)).unwrap_err();
            assert!(fault.to_string().starts_with(says), "{fault}");
            assert_eq!((fault.code(), fault.is_size()), (code, is_size));
        }
        assert_eq!(read(&[], None).unwrap_err().to_string(), "a site needs a site.json beside its files");
        assert_eq!(read(&[], Some(&" ".repeat(MANIFEST_MAX_BYTES + 1))).unwrap_err(), Fault::LargeManifest);
    }

    #[test]
    fn site_json_says_what_the_site_is() {
        let site = |manifest: Value| read(&[], Some(&manifest.to_string()));
        let full =
            site(json!({ "title": " My\nsite ", "description": " Of mine ", "entry": "index.html", "colour": "red", "from": { "source": "ci", "version": "1.0" } })).unwrap();
        assert_eq!(
            serde_json::to_value(&full.manifest).unwrap(),
            json!({ "version": 1, "title": "My site", "entry": "index.html", "description": "Of mine", "from": { "source": "ci", "version": "1.0" } })
        );
        assert_eq!(full.warnings, ["colour is not a known field and is ignored"]);
        let foreign = site(json!({ "title": "X", "description": " ", "from": "me" })).unwrap();
        assert_eq!((foreign.manifest.description, foreign.manifest.from, foreign.warnings.len()), (None, None, 1));
        for (manifest, says) in [
            (json!([]), "must be a JSON object"),
            (json!({ "title": "X", "version": 2 }), "version must be 1, found 2"),
            (json!({ "version": 1.0 }), "title is required"),
            (json!({ "title": " " }), "title is required"),
            (json!({ "title": "x".repeat(81) }), "title must be at most 80 characters"),
            (json!({ "title": "X", "description": 1 }), "description must be a text"),
            (json!({ "title": "X", "description": "x".repeat(501) }), "description must be a text"),
            (json!({ "title": "X", "entry": "data.json" }), "entry must be the path of a page"),
            (json!({ "title": "X", "entry": "../index.html" }), "entry must be the path of a page"),
            (json!({ "title": "X", "entry": "start.html" }), "names \"start.html\" as its entry, which is not a file of the site"),
        ] {
            let fault = site(manifest.clone()).unwrap_err();
            assert!(fault.to_string().starts_with(&format!("site.json {says}")), "{manifest}: {fault}");
            assert_eq!(fault.code(), "invalid_site");
        }
        assert!(read(&[], Some("{")).unwrap_err().to_string().starts_with("site.json is not valid JSON: "));
        assert!(read(&[], Some(&format!("\u{feff}{}", manifest()))).is_ok());
    }
}
