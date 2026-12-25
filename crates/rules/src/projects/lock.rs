//! The lock of a project of packages: every package it installs from PyPI, each at one version and with the hash of
//! every file that may be installed for it.

use std::collections::HashSet;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::ops::Deref;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::is_word;
use crate::checked::Not;
use crate::hash::Sha256;
use crate::text::hides_in_lines;

/// The name of a package of PyPI, as somebody wrote it. Two are equal when PyPI takes them for the same package:
/// `Flask_Login` is `flask-login`.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
pub struct PackageName(String);

impl PackageName {
    /// What PyPI compares: small letters, and every run of `-`, `_` and `.` as one.
    fn compared(&self) -> impl Iterator<Item = u8> {
        let parts = self.0.split(['-', '_', '.']).filter(|part| !part.is_empty());
        parts.flat_map(|part| part.bytes().map(|b| b.to_ascii_lowercase()).chain(*b"-"))
    }
}

impl PartialEq for PackageName {
    fn eq(&self, other: &Self) -> bool {
        self.compared().eq(other.compared())
    }
}

impl Eq for PackageName {}

impl Hash for PackageName {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.compared().for_each(|b| b.hash(state));
    }
}

impl TryFrom<String> for PackageName {
    type Error = Not;

    fn try_from(name: String) -> Result<Self, Not> {
        if is_named(&name, 100, b"._-") { Ok(Self(name)) } else { Err(Not("the name of a package")) }
    }
}

impl TryFrom<&str> for PackageName {
    type Error = Not;

    fn try_from(name: &str) -> Result<Self, Not> {
        Self::try_from(name.to_owned())
    }
}

impl From<PackageName> for String {
    fn from(name: PackageName) -> Self {
        name.0
    }
}

impl Deref for PackageName {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for PackageName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(&self.0)
    }
}

/// A package and its exact version, as a lock names them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "PackageVersion")]
pub struct Locked {
    pub name: PackageName,
    pub version: String,
}

/// A lock. In JSON it is its text, of which each line is `name==version --hash=sha256:<hex>` with one hash or more and
/// nothing else: no option, address, path, comment or empty line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Lock {
    text: String,
    packages: Vec<Locked>,
}

/// Why a text is no lock.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoLock {
    #[error("the lock must be text that names at least one package")]
    Empty,
    #[error("the lock is larger than {} KB", Lock::MAX_BYTES / 1024)]
    TooLarge,
    #[error("the lock holds a control character, one that changes the direction of text, or another that does not show")]
    Hides,
    #[error("the lock names more than {} packages", Lock::MAX_PACKAGES)]
    TooMany,
    #[error("line {0} of the lock is not name==version followed by --hash=sha256:<64 hex digits>, once or more, separated by single spaces")]
    Line(usize),
    #[error("line {line} of the lock names {name} a second time")]
    Twice { line: usize, name: PackageName },
}

/// What changes from one lock to another.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "PackageChanges")]
pub struct Changes {
    pub added: Vec<Locked>,
    pub removed: Vec<Locked>,
    pub changed: Vec<Moved>,
}

/// A package that another version takes the place of.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "PackageMoved")]
pub struct Moved {
    pub name: PackageName,
    pub from: String,
    pub to: String,
}

impl Lock {
    /// Twice what a large project has: pandas, matplotlib, fastapi, sqlalchemy and all below them are 35 packages and
    /// 90 KB, with the hash of every wheel.
    pub const MAX_BYTES: usize = 192 * 1024;
    const MAX_PACKAGES: usize = 300;

    /// The packages, in the order of the lines.
    pub fn packages(&self) -> &[Locked] {
        &self.packages
    }

    pub fn package(&self, name: &PackageName) -> Option<&Locked> {
        self.packages.iter().find(|locked| locked.name == *name)
    }

    /// What tells two locks apart, for the hub, the runner and its helper.
    pub fn sha256(&self) -> Sha256 {
        Sha256::of(&self.text)
    }

    pub fn changes_to(&self, new: &Self) -> Changes {
        let not_in = |lock: &Self, packages: &[Locked]| packages.iter().filter(|p| lock.package(&p.name).is_none()).cloned().collect();
        let moved = |now: &Locked| {
            let before = self.package(&now.name).filter(|before| before.version != now.version)?;
            Some(Moved { name: now.name.clone(), from: before.version.clone(), to: now.version.clone() })
        };
        Changes { added: not_in(self, &new.packages), removed: not_in(new, &self.packages), changed: new.packages.iter().filter_map(moved).collect() }
    }
}

impl TryFrom<String> for Lock {
    type Error = NoLock;

    fn try_from(text: String) -> Result<Self, NoLock> {
        if text.is_empty() {
            return Err(NoLock::Empty);
        }
        if text.len() > Self::MAX_BYTES {
            return Err(NoLock::TooLarge);
        }
        if hides_in_lines(&text) {
            return Err(NoLock::Hides);
        }
        let lines = || text.strip_suffix('\n').unwrap_or(&text).split('\n');
        if lines().count() > Self::MAX_PACKAGES {
            return Err(NoLock::TooMany);
        }
        let mut packages = Vec::new();
        let mut names = HashSet::new();
        for (i, line) in lines().enumerate() {
            let locked = read_line(line).ok_or(NoLock::Line(i + 1))?;
            if !names.insert(locked.name.clone()) {
                return Err(NoLock::Twice { line: i + 1, name: locked.name });
            }
            packages.push(locked);
        }
        Ok(Self { text, packages })
    }
}

impl TryFrom<&str> for Lock {
    type Error = NoLock;

    fn try_from(text: &str) -> Result<Self, NoLock> {
        Self::try_from(text.to_owned())
    }
}

impl From<Lock> for String {
    fn from(lock: Lock) -> Self {
        lock.text
    }
}

impl Deref for Lock {
    type Target = str;

    fn deref(&self) -> &str {
        &self.text
    }
}

fn read_line(line: &str) -> Option<Locked> {
    let (package, hashes) = line.split_once(' ')?;
    let (name, version) = package.split_once("==")?;
    let is_hash = |word: &str| word.strip_prefix("--hash=sha256:").is_some_and(|hash| Sha256::try_from(hash).is_ok());
    let is_line = is_named(version, 64, b"._+!-") && hashes.split(' ').all(is_hash);
    is_line.then(|| PackageName::try_from(name).ok()).flatten().map(|name| Locked { name, version: version.to_owned() })
}

/// The form of a package's name and of a version: a letter or a digit at both ends, and some characters more between.
fn is_named(text: &str, max: usize, between: &[u8]) -> bool {
    let end = |c: char| c.is_ascii_alphanumeric();
    is_word(text, max, between) && text.starts_with(end) && text.ends_with(end)
}

/// What a project of packages is made of: all that a lock names, one of which is the main one, whose commands are the
/// project's. In JSON these are the fields `package` and `lock` of whatever has them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Written", into = "Written")]
pub struct Packages {
    main: Locked,
    lock: Lock,
}

#[derive(Serialize, Deserialize)]
struct Written {
    package: PackageName,
    lock: Lock,
}

/// A main package that the lock does not name.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("package {0} is not a line of the lock")]
pub struct NoMain(pub PackageName);

impl Packages {
    pub fn new(main: PackageName, lock: Lock) -> Result<Self, NoMain> {
        match lock.package(&main).cloned() {
            Some(main) => Ok(Self { main, lock }),
            None => Err(NoMain(main)),
        }
    }

    /// The main package, named as the lock names it.
    pub fn main(&self) -> &Locked {
        &self.main
    }

    pub fn lock(&self) -> &Lock {
        &self.lock
    }
}

impl TryFrom<Written> for Packages {
    type Error = NoMain;

    fn try_from(Written { package, lock }: Written) -> Result<Self, NoMain> {
        Self::new(package, lock)
    }
}

impl From<Packages> for Written {
    fn from(packages: Packages) -> Self {
        Self { package: packages.main.name, lock: packages.lock }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The line of a lock for `name==version`, with a hash that the digit gives.
    fn line(package: &str, digit: &str) -> String {
        format!("{package} --hash=sha256:{}", digit.repeat(64))
    }

    fn lock(packages: &[&str]) -> Lock {
        packages.iter().map(|package| line(package, "a") + "\n").collect::<String>().try_into().unwrap()
    }

    fn name(name: &str) -> PackageName {
        name.try_into().unwrap()
    }

    #[test]
    fn a_packages_name_is_compared_as_pypi_does() {
        assert_eq!(name("Flask_Login"), name("flask-login"));
        assert_eq!(name("zope.interface"), name("Zope--_.interface"));
        assert_ne!(name("ab"), name("a-b"));
        assert_ne!(name("a-b"), name("a-b-c"));
        assert!(HashSet::from([name("Flask_Login")]).contains(&name("flask.login")));
        assert_eq!(name("Flask_Login").to_string(), "Flask_Login");
        for bad in ["", "-a", "a-", ".", "a b", "a/b", "ä", &"a".repeat(101)] {
            assert!(PackageName::try_from(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_lock_names_each_package_once_with_its_hashes() {
        let text = format!("{} --hash=sha256:{}\n{}", line("Coach==1.4.0", "a"), "b".repeat(64), line("numpy==2.0+cpu!1", "c"));
        for text in [text.clone(), format!("{text}\n")] {
            let lock = Lock::try_from(&*text).unwrap();
            let packages: Vec<_> = lock.packages().iter().map(|p| (&*p.name, &*p.version)).collect();
            assert_eq!(packages, [("Coach", "1.4.0"), ("numpy", "2.0+cpu!1")]);
            assert_eq!(lock.package(&name("coach")).unwrap().version, "1.4.0");
            assert!(lock.package(&name("pandas")).is_none());
            assert_eq!(lock.sha256(), Sha256::of(&text));
            assert_eq!(serde_json::to_value(&lock).unwrap(), json!(text));
        }
    }

    #[test]
    fn what_is_no_lock_is_said_with_its_line() {
        let good = line("a==1", "a");
        let why = |text: &str| Lock::try_from(text).unwrap_err().to_string();
        assert_eq!(why(""), "the lock must be text that names at least one package");
        assert_eq!(why(&"a".repeat(Lock::MAX_BYTES + 1)), "the lock is larger than 192 KB");
        for hides in ["\r", "\u{202e}", "\u{200b}", "\0"] {
            assert_eq!(why(&format!("{good}{hides}\n")), "the lock holds a control character, one that changes the direction of text, or another that does not show");
        }
        let many = |n: usize| (0..n).map(|i| line(&format!("p{i}==1"), "a") + "\n").collect::<String>();
        assert_eq!(Lock::try_from(many(300)).unwrap().packages().len(), 300);
        assert_eq!(why(&many(301)), "the lock names more than 300 packages");
        assert_eq!(why(&format!("{good}\n{}", line("A==2", "b"))), "line 2 of the lock names A a second time");
        for bad in [
            "",
            " ",
            "a==1",
            "a>=1 --hash=sha256:aa",
            "-r other.txt",
            "# a",
            &format!(" {good}"),
            &format!("{good} "),
            &good.replace(' ', "  "),
            &good.replace("==", "==="),
            &good.to_uppercase(),
        ] {
            assert_eq!(
                why(&format!("{good}\n{bad}\n{good}")),
                "line 2 of the lock is not name==version followed by --hash=sha256:<64 hex digits>, once or more, separated by single spaces",
                "{bad}"
            );
        }
        assert_eq!(Lock::try_from(format!("{good}\n\n")), Err(NoLock::Line(2)));
    }

    #[test]
    fn what_changes_between_two_locks_is_said_by_package() {
        let (old, new) = (lock(&["Coach==1", "gone==1", "same==1"]), lock(&["new==3", "same==1", "coach==2"]));
        assert_eq!(
            serde_json::to_value(old.changes_to(&new)).unwrap(),
            json!({
                "added": [{ "name": "new", "version": "3" }],
                "removed": [{ "name": "gone", "version": "1" }],
                "changed": [{ "name": "coach", "from": "1", "to": "2" }],
            })
        );
        assert_eq!(old.changes_to(&old), Changes::default());
    }

    #[test]
    fn the_main_package_is_one_of_the_lock_and_named_as_there() {
        let packages = Packages::new(name("COACH"), lock(&["numpy==2", "coach==1"])).unwrap();
        assert_eq!((&*packages.main().name, &*packages.main().version), ("coach", "1"));
        let written = json!({ "package": "coach", "lock": &**packages.lock() });
        assert_eq!(serde_json::to_value(&packages).unwrap(), written);
        assert_eq!(serde_json::from_value::<Packages>(written).unwrap(), packages);
        assert_eq!(Packages::new(name("pandas"), lock(&["coach==1"])).unwrap_err().to_string(), "package pandas is not a line of the lock");
    }
}
