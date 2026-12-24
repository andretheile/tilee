//! A `uv.lock`, read for pip: uv itself is not in the workspace.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::Deserialize;
use tilee_rules::projects::PackageName;

use super::lock_file::shown;
use crate::refusal::{Refusal, Result};

/// The packages that a project may need, on whatever machine.
#[derive(Deserialize)]
pub(super) struct UvLock {
    #[serde(default, rename = "package")]
    packages: Vec<Package>,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
struct Package {
    name: PackageName,
    version: Option<String>,
    /// Where it comes from, such as `{ registry = "https://pypi.org/simple" }`.
    #[serde(default)]
    source: toml::Table,
    #[serde(default)]
    dependencies: Vec<Dependency>,
    #[serde(default)]
    optional_dependencies: HashMap<String, Vec<Dependency>>,
    #[serde(default)]
    wheels: Vec<File>,
    sdist: Option<File>,
}

#[derive(Deserialize)]
struct Dependency {
    name: PackageName,
    /// Said when the lock has the package in several versions.
    version: Option<String>,
    /// On which machines it is needed: `sys_platform == 'win32'`.
    marker: Option<String>,
    #[serde(default)]
    extra: Vec<String>,
}

#[derive(Deserialize)]
struct File {
    hash: Option<String>,
}

fn unread(why: String) -> Refusal {
    Refusal::new("env_failed", format!("uv.lock could not be read: {why}"))
}

impl UvLock {
    pub fn read(text: &str) -> Result<Self> {
        toml::from_str(text).map_err(|error| unread(shown(error.message())))
    }

    /// Whether everything that comes from an index has a hash, its source or each of its wheels.
    pub fn is_hashed(&self) -> bool {
        let is_fetched = |package: &&Package| package.source.contains_key("registry");
        let has = |file: &File| file.hash.as_ref().is_some_and(|hash| !hash.is_empty());
        self.packages.iter().filter(is_fetched).all(|package| (!package.wheels.is_empty() && package.wheels.iter().all(has)) || package.sdist.as_ref().is_some_and(has))
    }

    /// Every condition in it, each once. What holds is Python's to say, whose machine this is.
    pub fn markers(&self) -> Vec<&str> {
        let mut met = HashSet::new();
        let needed = self.packages.iter().flat_map(|package| package.dependencies.iter().chain(package.optional_dependencies.values().flatten()));
        needed.filter_map(|one| one.marker.as_deref()).filter(|marker| met.insert(*marker)).collect()
    }

    /// The packages that the project needs where these conditions hold, as pip reads them: each with its version and
    /// the hash of every file that there is for it.
    pub fn requirements(&self, holds: &HashSet<&str>) -> Result<String> {
        let is_project = |package: &&Package| ["editable", "virtual"].iter().any(|kind| package.source.get(*kind).and_then(toml::Value::as_str) == Some("."));
        let mut projects = self.packages.iter().filter(is_project);
        let (Some(project), None) = (projects.next(), projects.next()) else { return Err(unread("the project itself is not found in it".to_owned())) };

        let mut wanted: Vec<&Package> = Vec::new();
        // A package that is needed once more, with another extra, is looked at once more for that.
        let mut met = HashSet::new();
        let mut open: VecDeque<_> = project.dependencies.iter().collect();
        while let Some(need) = open.pop_front() {
            if need.marker.as_ref().is_some_and(|marker| !holds.contains(&**marker)) {
                continue;
            }
            let package = self.find(need)?;
            if met.insert((std::ptr::from_ref(package), None)) {
                wanted.push(package);
                open.extend(&package.dependencies);
            }
            for extra in &need.extra {
                if met.insert((std::ptr::from_ref(package), Some(extra))) {
                    open.extend(package.optional_dependencies.get(extra).into_iter().flatten());
                }
            }
        }
        wanted.sort_by_key(|package| package.name.to_lowercase());
        wanted.into_iter().map(Package::line).collect()
    }

    /// The one package that is meant.
    fn find(&self, need: &Dependency) -> Result<&Package> {
        let mut found = self.packages.iter().filter(|package| package.name == need.name && (need.version.is_none() || package.version == need.version));
        match (found.next(), found.next()) {
            (Some(package), None) => Ok(package),
            _ => Err(unread(format!("{} cannot be told apart", need.name))),
        }
    }
}

impl Package {
    fn line(&self) -> Result<String> {
        let is_from_pypi = self.source.get("registry").and_then(toml::Value::as_str).is_some_and(|index| index.trim_end_matches('/') == "https://pypi.org/simple");
        if !is_from_pypi {
            let from = self.source.keys().next().map_or("no source".to_owned(), |kind| shown(kind));
            return Err(unread(format!("{} does not come from PyPI ({from})", self.name)));
        }
        let hashes: Vec<_> = self.wheels.iter().chain(&self.sdist).filter_map(|file| file.hash.as_deref()).collect();
        match (&self.version, hashes.is_empty()) {
            (Some(version), false) => Ok(hashes.iter().fold(format!("{}=={version}", self.name), |line, hash| line + " --hash=" + hash) + "\n"),
            (None, _) => Err(unread(format!("{} has no version", self.name))),
            (_, true) => Err(unread(format!("{} has no hash", self.name))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCK: &str = r#"
version = 1
requires-python = ">=3.12"

[[package]]
name = "coach"
version = "0.1.0"
source = { editable = "." }
dependencies = [
    { name = "web", extra = ["fast"] },
    { name = "colorama", marker = "sys_platform == 'win32'" },
    { name = "numpy", version = "2.0", marker = "python_full_version >= '3.12'" },
]

[package.dev-dependencies]
dev = [{ name = "pytest" }]

[[package]]
name = "web"
version = "1.0"
source = { registry = "https://pypi.org/simple" }
dependencies = [{ name = "Typing_Extensions" }]
sdist = { url = "https://x/web.tar.gz", hash = "sha256:aa", size = 1 }
wheels = [{ url = "https://x/web.whl", hash = "sha256:ab" }]

[package.optional-dependencies]
fast = [{ name = "loop" }, { name = "web" }]
slow = [{ name = "unwanted" }]

[[package]]
name = "typing-extensions"
version = "4.0"
source = { registry = "https://pypi.org/simple/" }
wheels = [{ hash = "sha256:b0" }]

[[package]]
name = "loop"
version = "3"
source = { registry = "https://pypi.org/simple" }
wheels = [{ hash = "sha256:c0" }, { hash = "sha256:c1" }]

[[package]]
name = "numpy"
version = "1.0"
source = { registry = "https://pypi.org/simple" }
wheels = [{ hash = "sha256:d1" }]

[[package]]
name = "numpy"
version = "2.0"
source = { registry = "https://pypi.org/simple" }
wheels = [{ hash = "sha256:d2" }]

[[package]]
name = "colorama"
version = "1"
source = { git = "https://evil.example/x" }
"#;

    fn requirements(lock: &str, holds: &[&str]) -> Result<String> {
        UvLock::read(lock).unwrap().requirements(&holds.iter().copied().collect())
    }

    #[test]
    fn pip_gets_what_the_project_needs_here() {
        let lock = UvLock::read(LOCK).unwrap();
        assert_eq!(lock.markers(), ["sys_platform == 'win32'", "python_full_version >= '3.12'"]);
        assert!(lock.is_hashed());
        assert_eq!(
            requirements(LOCK, &["python_full_version >= '3.12'"]).unwrap(),
            "loop==3 --hash=sha256:c0 --hash=sha256:c1\nnumpy==2.0 --hash=sha256:d2\ntyping-extensions==4.0 --hash=sha256:b0\nweb==1.0 --hash=sha256:ab --hash=sha256:aa\n"
        );
    }

    #[test]
    fn a_lock_that_pip_cannot_follow_says_why() {
        let why = |lock: &str, holds: &[&str]| requirements(lock, holds).unwrap_err().message.trim_start_matches("uv.lock could not be read: ").to_owned();
        assert_eq!(why(LOCK, &["sys_platform == 'win32'"]), "colorama does not come from PyPI (git)");
        assert_eq!(why(&LOCK.replace("{ editable = \".\" }", "{ git = \"x\" }"), &[]), "the project itself is not found in it");
        assert_eq!(why(&LOCK.replace("version = \"2.0\", marker", "marker"), &["python_full_version >= '3.12'"]), "numpy cannot be told apart");
        let bare = LOCK.replace("{ hash = \"sha256:b0\" }", "{ url = \"x\" }");
        assert_eq!(why(&bare, &[]), "typing-extensions has no hash");
        assert!(!UvLock::read(&bare).unwrap().is_hashed());
        assert!(UvLock::read("package = 1").is_err_and(|refusal| refusal.code == "env_failed"));
    }
}
