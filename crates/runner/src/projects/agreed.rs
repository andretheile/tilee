//! What the person agreed to: each project at a commit or with a lock, as the hub keeps it.
//!
//! The hub's word decides, and nothing in the workspace does. The repository has a copy of it, `projects.json`, for whoever
//! builds there to read; the runner writes it and never reads it back.

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_rules::hash::Sha256;
use tilee_rules::json;
use tilee_rules::projects::{Address, Commit, FetchSecret, Hosts, Name, Packages};
use tilee_workspace::projects::Holds;

/// A project that the person agreed to.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Project {
    pub name: Name,
    /// The hosts that its programs reach.
    pub hosts: Hosts,
    pub purpose: String,
    #[serde(flatten)]
    pub of: Of,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub enum Of {
    Repository(Repository),
    Packages(Packages),
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    #[serde(rename = "url")]
    pub address: Address,
    pub commit: Commit,
    /// The one secret that may go to the repository's host.
    pub fetch_secret: Option<FetchSecret>,
}

impl Project {
    /// What it is a version of, in words for whoever builds.
    pub fn shown(&self) -> String {
        match &self.of {
            Of::Repository(Repository { address, .. }) => address.to_string(),
            Of::Packages(packages) => format!("{} {}", packages.main().name, packages.main().version),
        }
    }

    /// Its version, as the log has it.
    pub fn version(&self) -> String {
        match &self.of {
            Of::Repository(Repository { commit, .. }) => short(commit).to_owned(),
            Of::Packages(packages) => short(&packages.lock().sha256()).to_owned(),
        }
    }

    pub fn packages(&self) -> Option<&Packages> {
        if let Of::Packages(packages) = &self.of { Some(packages) } else { None }
    }

    pub fn repository(&self) -> Option<&Repository> {
        if let Of::Repository(repository) = &self.of { Some(repository) } else { None }
    }

    /// Whether a folder holds this version of it.
    pub fn is_in(&self, holds: &Holds) -> bool {
        match &self.of {
            Of::Repository(repository) => holds.commit.as_ref() == Some(&repository.commit),
            Of::Packages(packages) => holds.lock.as_ref() == Some(&packages.lock().sha256()) && holds.env.is_some(),
        }
    }

    /// Whether it is of the same version as another.
    pub fn is_as(&self, other: &Self) -> bool {
        match (&self.of, &other.of) {
            (Of::Repository(one), Of::Repository(two)) => one.commit == two.commit,
            (Of::Packages(one), Of::Packages(two)) => one.lock() == two.lock(),
            _ => false,
        }
    }
}

/// A change that the person agreed to.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub kind: ChangeKind,
    /// How the project is after it.
    #[serde(flatten)]
    pub project: Project,
    /// Where it was when they agreed.
    pub from_commit: Option<Commit>,
    pub from_lock_sha256: Option<Sha256>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Add,
    Update,
}

impl ChangeKind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Add => "add",
            Self::Update => "update",
        }
    }
}

impl Change {
    /// Why it is no change of the project as it is `now`, if it is none.
    pub fn problem(&self, now: &Project) -> Option<String> {
        let name = &self.project.name;
        match (&self.project.of, &now.of) {
            (Of::Repository(_), Of::Repository(now)) if self.from_commit.as_ref() == Some(&now.commit) => None,
            (Of::Packages(_), Of::Packages(now)) if self.from_lock_sha256.as_ref() == Some(&now.lock().sha256()) => None,
            (Of::Repository(_), _) => Some(format!("{name} is not at {} any more", self.from_commit.as_ref().map_or("", |commit| short(commit)))),
            (Of::Packages(_), _) => Some(format!("{name} is not at that lock any more")),
        }
    }
}

/// The beginning of a commit or a hash, as people name one.
pub fn short(name: &str) -> &str {
    name.get(..12).unwrap_or(name)
}

/// All that the hub says, as it is on the wire.
#[derive(Deserialize)]
pub struct Written {
    projects: Vec<Value>,
}

/// All that the person agreed to.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Agreed {
    pub projects: BTreeMap<Name, Project>,
    /// Those of which the hub says something that this runner does not understand, as one of another version may. They stay
    /// as they are, and do not run.
    pub unreadable: BTreeSet<Name>,
}

impl From<Written> for Agreed {
    fn from(written: Written) -> Self {
        let mut agreed = Self::default();
        for project in written.projects {
            let name = project.get("name").and_then(Value::as_str).and_then(|name| Name::try_from(name).ok());
            match Project::deserialize(project) {
                Ok(project) => _ = agreed.projects.insert(project.name.clone(), project),
                Err(_) => agreed.unreadable.extend(name),
            }
        }
        agreed.unreadable.retain(|name| !agreed.projects.contains_key(name));
        agreed
    }
}

impl Agreed {
    pub fn has(&self, name: &Name) -> bool {
        self.projects.contains_key(name) || self.unreadable.contains(name)
    }

    pub fn names(&self) -> BTreeSet<Name> {
        self.projects.keys().chain(&self.unreadable).cloned().collect()
    }

    /// The copy of it that the repository has.
    pub fn copy(&self) -> String {
        let projects: Map<_, _> = self.projects.values().map(|project| (project.name.to_string(), project.copy())).collect();
        let note = "Written by the runner from what the person agreed to on the board page; edits here change nothing.";
        json::stringify_indented(&json!({ "version": 1, "note": note, "projects": projects })) + "\n"
    }
}

impl Project {
    /// What whoever builds is told of it.
    pub fn listed(&self) -> Value {
        let Self { name, hosts, purpose, of } = self;
        match of {
            Of::Repository(Repository { address, commit, fetch_secret }) => {
                json!({ "source": "repository", "name": name, "url": address, "commit": commit, "hosts": hosts, "purpose": purpose, "fetchSecret": fetch_secret })
            }
            Of::Packages(packages) => {
                let (main, lock) = (packages.main(), packages.lock());
                json!({
                    "source": "packages",
                    "name": name,
                    "package": main.name,
                    "version": main.version,
                    "packages": lock.packages().len(),
                    "lockSha256": lock.sha256(),
                    "hosts": hosts,
                    "purpose": purpose,
                })
            }
        }
    }

    fn copy(&self) -> Value {
        let Self { hosts, purpose, of, .. } = self;
        match of {
            Of::Packages(packages) => {
                let main = packages.main();
                json!({ "package": main.name, "version": main.version, "lockSha256": packages.lock().sha256(), "hosts": hosts, "purpose": purpose })
            }
            Of::Repository(Repository { address, commit, fetch_secret }) => {
                let mut copy = json!({ "url": address, "commit": commit, "hosts": hosts });
                if let Some(secret) = fetch_secret {
                    copy["fetchSecret"] = json!(secret);
                }
                copy["purpose"] = json!(purpose);
                copy
            }
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn lock(version: &str) -> String {
        format!("coach-tool=={version} --hash=sha256:{}\ntinydep==1.0.0 --hash=sha256:{}\n", "a".repeat(64), "b".repeat(64))
    }

    pub fn packages(name: &str, version: &str) -> Value {
        json!({ "name": name, "hosts": ["api.example.com"], "purpose": "Coaching", "source": "packages", "package": "coach-tool", "lock": lock(version), "lockSha256": "x" })
    }

    pub fn repository(name: &str, commit: char) -> Value {
        let secret = json!({ "name": "REPO_READ", "host": "githost.test" });
        json!({ "name": name, "hosts": [], "purpose": "P", "source": "repository", "url": "https://githost.test/a/b", "commit": commit.to_string().repeat(40), "fetchSecret": secret })
    }

    pub fn agreed(projects: Value) -> Agreed {
        serde_json::from_value::<Written>(json!({ "projects": projects })).unwrap().into()
    }

    #[test]
    fn what_cannot_be_read_is_known_by_its_name() {
        let newer = json!({ "name": "newer", "source": "image", "hosts": [], "purpose": "" });
        let odd = json!([newer, { "name": "Not one" }, 7, packages("coach", "1.0"), repository("own", 'c'), { "name": "own", "source": "image" }]);
        let agreed = agreed(odd);
        assert_eq!(agreed.projects.keys().map(|name| &**name).collect::<Vec<_>>(), ["coach", "own"]);
        assert_eq!(agreed.unreadable.iter().map(|name| &**name).collect::<Vec<_>>(), ["newer"]);
        assert_eq!((agreed.projects["coach"].shown().as_str(), agreed.projects["own"].shown().as_str()), ("coach-tool 1.0", "https://githost.test/a/b"));
    }

    #[test]
    fn the_copy_has_the_form_that_it_always_had() {
        let agreed = agreed(json!([repository("own", 'c'), packages("coach", "1.0")]));
        let copy: Value = serde_json::from_str(&agreed.copy()).unwrap();
        let sha = agreed.projects["coach"].packages().unwrap().lock().sha256();
        let expected = json!({
            "version": 1,
            "note": "Written by the runner from what the person agreed to on the board page; edits here change nothing.",
            "projects": {
                "coach": { "package": "coach-tool", "version": "1.0", "lockSha256": sha, "hosts": ["api.example.com"], "purpose": "Coaching" },
                "own": { "url": "https://githost.test/a/b", "commit": "c".repeat(40), "hosts": [], "fetchSecret": { "name": "REPO_READ", "host": "githost.test" }, "purpose": "P" },
            },
        });
        assert_eq!(serde_json::to_string(&copy).unwrap(), serde_json::to_string(&expected).unwrap());
        assert!(agreed.copy().starts_with("{\n  \"version\": 1,\n") && agreed.copy().ends_with("}\n"));
    }

    #[test]
    fn a_change_is_one_of_the_version_that_the_person_saw() {
        let now = agreed(json!([repository("own", 'c'), packages("coach", "1.0")]));
        let change = |mut project: Value, from: Value| {
            project.as_object_mut().unwrap().extend(from.as_object().unwrap().clone());
            project["kind"] = json!("update");
            project["id"] = json!("r1");
            let change: Change = serde_json::from_value(project).unwrap();
            change.problem(&now.projects[&change.project.name])
        };
        let sha = now.projects["coach"].packages().unwrap().lock().sha256();
        assert_eq!(change(repository("own", 'd'), json!({ "fromCommit": "c".repeat(40) })), None);
        assert_eq!(change(repository("own", 'd'), json!({ "fromCommit": "b".repeat(40) })).unwrap(), "own is not at bbbbbbbbbbbb any more");
        assert_eq!(change(packages("coach", "2.0"), json!({ "fromLockSha256": sha })), None);
        assert_eq!(change(packages("coach", "2.0"), json!({ "fromLockSha256": null })).unwrap(), "coach is not at that lock any more");
        // Its kind stays.
        assert!(change(packages("own", "2.0"), json!({ "fromLockSha256": sha })).is_some());
    }
}
