//! The files by which a repository says exactly what is installed for it.

use std::collections::HashMap;

use serde::Deserialize;
use tilee_rules::projects::LockFile;
use tilee_rules::text::{first, is_hidden, spaced, trim};

use super::uv::UvLock;
use super::{Kind, MIB, text};
use crate::folder::Folder;
use crate::refusal::{Refusal, Result};

/// The file that counts of those that a checkout has. A refusal when there is none, or one that does not say exactly
/// what to install.
pub(super) fn find(repo: &Folder) -> Result<LockFile> {
    let is_there = |file: &LockFile| repo.look(file.as_str()).ok().flatten().is_some_and(|entry| entry.is_file());
    let missing = "no lock file: a project needs requirements.txt (or requirements.lock) with exact versions, uv.lock, package-lock.json or yarn.lock";
    let file = LockFile::ALL.into_iter().find(is_there).ok_or_else(|| Refusal::new("no_lock", missing))?;
    match file {
        LockFile::RequirementsLock | LockFile::Requirements if requirements(repo, file)?.lines.is_empty() && !needs_no_package(repo) => {
            let why = format!("{file} names no package, and the project does not say that it needs none (pyproject.toml without dependencies)");
            Err(Refusal::new("no_lock", why))
        }
        LockFile::Pnpm => Err(Refusal::new("unsupported", "pnpm-lock.yaml: pnpm is not in this workspace; a project with package-lock.json or yarn.lock is")),
        _ => Ok(file),
    }
}

pub(super) fn kind(file: LockFile) -> Kind {
    match file {
        LockFile::RequirementsLock | LockFile::Requirements | LockFile::Uv => Kind::Python,
        LockFile::Npm | LockFile::Yarn | LockFile::Pnpm => Kind::Node,
    }
}

/// How large such a file may be to be read.
pub(super) fn most(file: LockFile) -> u64 {
    match file {
        LockFile::RequirementsLock | LockFile::Requirements => MIB / 2,
        LockFile::Uv => 4 * MIB,
        LockFile::Npm | LockFile::Yarn | LockFile::Pnpm => 16 * MIB,
    }
}

/// Whether every package that the file has fetched comes with a hash. A file that cannot be read as what it is does
/// not say so.
pub(super) fn is_hashed(file: LockFile, text: &str) -> bool {
    match file {
        LockFile::RequirementsLock | LockFile::Requirements => Requirements::read(text).is_ok_and(|requirements| requirements.is_hashed()),
        LockFile::Uv => UvLock::read(text).is_ok_and(|lock| lock.is_hashed()),
        LockFile::Npm => npm_is_hashed(text),
        LockFile::Yarn => yarn_is_hashed(text),
        LockFile::Pnpm => false,
    }
}

/// The requirements of a checkout.
pub(super) fn requirements(repo: &Folder, file: LockFile) -> Result<Requirements> {
    let text = text(repo, file.as_str(), most(file)).ok_or_else(|| loose(format!("{file} is not a file of UTF-8 text, or it is larger than {} KB", most(file) / 1024)))?;
    Requirements::read(&text)
}

/// Whether a project says that it needs no package, so that an empty lock file is right.
fn needs_no_package(repo: &Folder) -> bool {
    let has_setup = repo.look("setup.py").ok().flatten().is_some();
    let manifest = text(repo, "pyproject.toml", MIB).and_then(|text| text.parse::<toml::Table>().ok());
    !has_setup
        && manifest.is_some_and(|manifest| {
            let field = |name| manifest.get("project").and_then(|project| project.get(name));
            let is_dynamic = field("dynamic").and_then(toml::Value::as_array).is_some_and(|names| names.iter().any(|name| name.as_str() == Some("dependencies")));
            field("dependencies").is_none_or(|needs| needs.as_array().is_some_and(Vec::is_empty)) && !is_dynamic
        })
}

fn loose(why: impl Into<String>) -> Refusal {
    Refusal::new("loose", why)
}

/// Packages for pip, each with its exact version: what is here is all that pip is given, and nothing in it is an
/// option of pip's but a hash.
#[derive(Debug, Default)]
pub struct Requirements {
    lines: Vec<Requirement>,
}

#[derive(Debug)]
struct Requirement {
    /// `name[extra]==1.0 ; python_version < "3.12"`
    package: String,
    /// `sha256:0123…`
    hashes: Vec<String>,
}

impl Requirements {
    pub fn read(text: &str) -> Result<Self> {
        // pip would read the file otherwise than it is read here, and find a package where this finds a remark.
        if text.starts_with('\u{feff}') {
            return Err(loose("the file starts with a byte-order mark: pip could read it otherwise than it is checked here"));
        }
        let names_a_coding = |line: &str| line.trim_start_matches([' ', '\t', '\u{c}']).starts_with('#') && (line.contains("coding:") || line.contains("coding="));
        if text.split('\n').take(2).any(names_a_coding) {
            return Err(loose("the file names a coding of its own in its first lines: pip would read it in that coding, otherwise than it is checked here"));
        }
        // What ends a line for pip ends it here, and a line that ends in `\` goes on.
        let text = text.replace("\\\r\n", " ").replace("\\\n", " ").replace("\r\n", "\n");
        let ends = |c| matches!(c, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{1c}'..='\u{1e}' | '\u{85}' | '\u{2028}' | '\u{2029}');
        let mut lines = Vec::new();
        for (i, line) in text.split(ends).enumerate() {
            if let Some(line) = Requirement::read(line).map_err(|why| loose(format!("line {}: {why}", i + 1)))? {
                lines.push(line);
            }
        }
        Ok(Self { lines })
    }

    pub(super) fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub(super) fn is_hashed(&self) -> bool {
        self.lines.iter().all(|line| !line.hashes.is_empty())
    }

    /// The file that pip gets.
    pub fn written(&self) -> Result<String> {
        if !self.is_hashed() && self.lines.iter().any(|line| !line.hashes.is_empty()) {
            return Err(loose("some packages carry a hash and some do not: pip takes all or none"));
        }
        let written = |line: &Requirement| line.hashes.iter().fold(line.package.clone(), |text, hash| text + " --hash=" + hash) + "\n";
        Ok(self.lines.iter().map(written).collect())
    }
}

impl Requirement {
    /// None for a line without a package; an error says why it is no package with its version.
    fn read(line: &str) -> Result<Option<Self>, String> {
        let line = without_remark(line).trim();
        if line.is_empty() {
            return Ok(None);
        }
        // The first word that begins as an option ends the package, for pip too.
        let (mut package, mut hashes) = (Vec::new(), Vec::new());
        for word in line.split_whitespace() {
            if !word.starts_with('-') && hashes.is_empty() {
                package.push(word);
            } else if let Some(hash) = word.strip_prefix("--hash=").filter(|hash| is_hash(hash) && !package.is_empty()) {
                hashes.push(hash.to_owned());
            } else if package.is_empty() {
                return Err(format!("\"{}\" is an option, not a package with its version", shown(line)));
            } else {
                return Err("only --hash=<algorithm>:<hex digits> may follow a package".to_owned());
            }
        }
        let package = package.join(" ");
        let name = package.split(';').next().unwrap_or_default().trim();
        if is_pinned(name) { Ok(Some(Self { package, hashes })) } else { Err(format!("\"{}\" has no exact version (package==version)", shown(name))) }
    }
}

/// A remark begins with a `#` at the start of a line or after a space.
fn without_remark(line: &str) -> &str {
    let begins = line.char_indices().find(|&(at, c)| c == '#' && line[..at].chars().next_back().is_none_or(char::is_whitespace));
    begins.map_or(line, |(at, _)| &line[..at])
}

/// An algorithm that pip knows, and hex digits: pip repeats a hash that it does not find, and its words are passed on.
fn is_hash(hash: &str) -> bool {
    hash.split_once(':').is_some_and(|(algorithm, digits)| {
        matches!(algorithm, "sha256" | "sha384" | "sha512") && (32..=128).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

/// `name==1.0` or `name[extra,other]==1.0`
fn is_pinned(package: &str) -> bool {
    let is_word = |text: &str, more: &[u8]| !text.is_empty() && text.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b) || more.contains(&b));
    let Some((name, version)) = package.split_once("==") else { return false };
    let (name, extras) = name.split_once('[').map_or((name, None), |(name, extras)| (name, Some(extras)));
    let is_name = is_word(name, b"") && name.starts_with(|c: char| c.is_ascii_alphanumeric());
    is_name && is_word(version, b"+!") && extras.is_none_or(|extras| extras.strip_suffix(']').is_some_and(|extras| is_word(extras, b",")))
}

/// What a refusal quotes of a stranger's file.
pub(super) fn shown(text: &str) -> String {
    first(trim(&spaced(text, is_hidden)), 60).to_owned()
}

/// What npm writes of a package. Its forms 2 and 3 name each by its folder, form 1 below the one that needs it.
#[derive(Deserialize)]
struct NpmLock {
    packages: Option<HashMap<String, NpmPackage>>,
    #[serde(default)]
    dependencies: Option<HashMap<String, NpmDependency>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[derive(Default)]
struct NpmPackage {
    integrity: Option<String>,
    link: bool,
    in_bundle: bool,
}

#[derive(Deserialize)]
struct NpmDependency {
    integrity: Option<String>,
    #[serde(default)]
    bundled: bool,
    dependencies: Option<HashMap<String, NpmDependency>>,
}

fn npm_is_hashed(text: &str) -> bool {
    fn all(needed: Option<&HashMap<String, NpmDependency>>) -> bool {
        needed.is_none_or(|needed| needed.values().all(|one| (one.bundled || has(one.integrity.as_ref())) && all(one.dependencies.as_ref())))
    }
    fn has(integrity: Option<&String>) -> bool {
        integrity.is_some_and(|hash| !hash.is_empty())
    }
    let Ok(lock) = serde_json::from_str::<NpmLock>(text) else { return false };
    match lock.packages {
        // The one without a name is the project itself, and a link leads to a folder of it.
        Some(packages) => packages.iter().all(|(folder, one)| folder.is_empty() || one.link || one.in_bundle || has(one.integrity.as_ref())),
        None => all(lock.dependencies.as_ref()),
    }
}

/// Yarn 1 writes `integrity` for what is fetched, which has `resolved`; later ones `checksum` for all but the project's own.
fn yarn_is_hashed(text: &str) -> bool {
    let is_later = text.contains("__metadata:");
    let mut entries: Vec<(&str, Vec<&str>)> = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#')) {
        match entries.last_mut() {
            Some((_, fields)) if line.starts_with([' ', '\t']) => fields.push(line.trim()),
            _ => entries.push((line, Vec::new())),
        }
    }
    entries.iter().all(|(name, fields)| {
        let has = |start: &str| fields.iter().any(|field| field.starts_with(start));
        if is_later {
            name.starts_with("__metadata") || fields.iter().any(|field| field.starts_with("resolution:") && field.contains("@workspace:")) || has("checksum:")
        } else {
            has("integrity ") || !has("resolved ")
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: &str = "--hash=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn refused(text: &str) -> String {
        Requirements::read(text).expect_err(text).message
    }

    #[test]
    fn pip_gets_packages_with_their_versions_and_nothing_else() {
        let text = format!("# made by hand\r\n\na==1.0 # a remark\nB_c.d[x,y]==2!1.0+cpu ; python_version < \"3.12\" \\\n   {HASH} {HASH}\n\u{c}e==3\n");
        let read = Requirements::read(&text).unwrap();
        assert_eq!(
            read.lines.iter().map(|line| (&*line.package, line.hashes.len())).collect::<Vec<_>>(),
            [("a==1.0", 0), ("B_c.d[x,y]==2!1.0+cpu ; python_version < \"3.12\"", 2), ("e==3", 0)]
        );
        assert_eq!(read.written().unwrap_err().message, "some packages carry a hash and some do not: pip takes all or none");
        assert_eq!(Requirements::read(&format!("a==1 {HASH}")).unwrap().written().unwrap(), format!("a==1 {HASH}\n"));
        assert_eq!(Requirements::read("a==1").unwrap().written().unwrap(), "a==1\n");
    }

    #[test]
    fn what_pip_would_read_as_more_is_refused_with_its_line() {
        for option in ["-r other.txt", "--index-url https://evil.example/simple", "-e git+https://evil.example/x", "--hash=sha256:00"] {
            assert!(refused(&format!("a==1\n{option}")).starts_with("line 2: \""), "{option}");
            assert!(refused(option).ends_with("is an option, not a package with its version"), "{option}");
        }
        for more in ["-e .", "--config-settings=x=y", "--hash=sha256:zz", "--hash=md5:0123456789abcdef0123456789abcdef", &format!("{HASH} b==1")] {
            assert_eq!(refused(&format!("a==1 {more}")), "line 1: only --hash=<algorithm>:<hex digits> may follow a package", "{more}");
        }
        for loose in ["a", "a>=1", "a==1,<2", "a @ https://evil.example/a.whl", "a==1.*", "./a.whl", "a b==1", "[x]==1", "a==${HOME}"] {
            assert!(refused(loose).ends_with("has no exact version (package==version)"), "{loose}");
        }
        assert!(refused("\u{feff}a==1").contains("byte-order mark"));
        for coding in ["# -*- coding: utf-7 -*-\na==1", "\n  # vim: fileencoding=utf-16\na==1"] {
            assert!(refused(coding).contains("names a coding of its own"), "{coding}");
        }
        assert!(Requirements::read("\n\n# coding: utf-7").is_ok());
        // Another line for pip, and so for this.
        assert!(refused("# remark\u{2028}evil").starts_with("line 2: \"evil\""));
        assert_eq!(refused(&format!("x\u{202e}{}", "y".repeat(80))), format!("line 1: \"x {}\" has no exact version (package==version)", "y".repeat(58)));
    }

    #[test]
    fn a_lock_is_hashed_when_every_package_in_it_is() {
        let npm = |text: &str| is_hashed(LockFile::Npm, text);
        assert!(npm(
            r#"{ "lockfileVersion": 3, "packages": { "": { "name": "x" }, "node_modules/a": { "version": "1.0.0", "integrity": "sha512-x", "dependencies": { "b": "1" } }, "node_modules/l": { "link": true }, "node_modules/a/node_modules/b": { "inBundle": true } } }"#
        ));
        assert!(!npm(r#"{ "packages": { "node_modules/a": { "resolved": "https://x" } } }"#));
        assert!(npm(r#"{ "dependencies": { "a": { "integrity": "sha512-x", "dependencies": { "b": { "bundled": true } } } } }"#));
        assert!(!npm(r#"{ "dependencies": { "a": { "integrity": "sha512-x", "dependencies": { "b": {} } } } }"#));
        assert!(npm("{}") && !npm("[]") && !npm("") && !npm(r#"{ "packages": [] }"#));

        let yarn = |text: &str| is_hashed(LockFile::Yarn, text);
        let one = "# yarn lockfile v1\n\na@^1:\n  version \"1.0.0\"\n  resolved \"https://x\"\n";
        assert!(!yarn(one) && yarn(&format!("{one}  integrity sha512-x\n\n\"b@file:b\":\n  version \"0.0.0\"\n")));
        let later = "__metadata:\n  version: 8\n\n\"x@workspace:.\":\n  resolution: \"x@workspace:.\"\n\n\"a@npm:1\":\n  resolution: \"a@npm:1\"\n";
        assert!(!yarn(later) && yarn(&format!("{later}  checksum: 10/x\n")));

        let pip = |text: &str| is_hashed(LockFile::Requirements, text);
        assert!(pip(&format!("a==1 {HASH}")) && !pip(&format!("a==1 {HASH}\nb==1")) && !pip(&format!("a>=1 {HASH}")));
        assert!(!is_hashed(LockFile::Pnpm, ""));
    }

    #[test]
    fn the_file_that_counts_is_found_and_an_empty_one_only_when_nothing_is_needed() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Folder::open(dir.path()).unwrap();
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        let code = || find(&repo).unwrap_err().code;
        assert_eq!(code(), "no_lock");
        write("pnpm-lock.yaml", "");
        assert_eq!(code(), "unsupported");
        write("yarn.lock", "");
        assert_eq!(find(&repo).unwrap(), LockFile::Yarn);
        write("requirements.txt", "# none\n");
        assert_eq!(code(), "no_lock");
        write("pyproject.toml", "[project]\nname = \"x\"\ndependencies = []\n");
        assert_eq!((find(&repo).unwrap(), kind(LockFile::Requirements)), (LockFile::Requirements, Kind::Python));
        for more in ["dynamic = [\"dependencies\"]\n", "dependencies = [\"a\"]\n"] {
            write("pyproject.toml", &format!("[project]\nname = \"x\"\n{more}"));
            assert_eq!(code(), "no_lock", "{more}");
        }
        std::os::unix::fs::symlink("requirements.txt", dir.path().join("requirements.lock")).unwrap();
        write("requirements.txt", "a==1\n");
        assert_eq!(find(&repo).unwrap(), LockFile::Requirements);
        write("requirements.txt", "a\n");
        assert_eq!(code(), "loose");
    }
}
