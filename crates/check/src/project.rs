//! A project of packages that goes with a tile, and what somebody says yes to when they take both.

use std::collections::BTreeSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tilee_rules::hash::{Sha256, sha256};
use tilee_rules::json::stringify;
use tilee_rules::projects::{Hosts, Locked, Name, Packages};

/// The project, as its owner's record had it when they offered the tile, or as its gallery has it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(into = "Written")]
pub struct Project {
    pub name: Name,
    #[serde(flatten)]
    pub packages: Packages,
    pub hosts: Hosts,
    /// What it is for, in the words its owner agreed to.
    pub purpose: String,
    /// Its version in the gallery it is from.
    #[serde(rename = "galleryVersion", default)]
    pub gallery_version: Option<u32>,
}

/// The lock's hash is written down with it, for whoever reads the record without this crate.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Written {
    name: Name,
    #[serde(flatten)]
    packages: Packages,
    lock_sha256: Sha256,
    hosts: Hosts,
    purpose: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    gallery_version: Option<u32>,
}

impl From<Project> for Written {
    fn from(Project { name, packages, hosts, purpose, gallery_version }: Project) -> Self {
        Self { name, lock_sha256: packages.lock().sha256(), packages, hosts, purpose, gallery_version }
    }
}

/// A project as a page shows it, before somebody says yes to it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "EntryProjectView")]
pub struct ShownProject {
    pub name: Name,
    /// The main package, and its version.
    #[serde(rename = "package")]
    pub main: String,
    pub version: String,
    /// All of them, the main one as well.
    pub packages: Vec<Locked>,
    pub lock_sha256: Sha256,
    pub hosts: Hosts,
    pub purpose: String,
    /// What the page sends back with the yes.
    pub digest: String,
}

impl Project {
    #[must_use]
    pub fn shown(&self) -> ShownProject {
        let (main, lock) = (self.packages.main(), self.packages.lock());
        ShownProject {
            name: self.name.clone(),
            main: main.name.to_string(),
            version: main.version.clone(),
            packages: lock.packages().to_vec(),
            lock_sha256: lock.sha256(),
            hosts: self.hosts.clone(),
            purpose: self.purpose.clone(),
            digest: self.yes(),
        }
    }

    /// What a yes to this project names, so that nobody says yes to anything they were not shown. In whatever order the
    /// hosts stand, it is the same.
    #[must_use]
    pub fn yes(&self) -> String {
        let hosts: BTreeSet<&str> = self.hosts.iter().map(|host| &**host).collect();
        sha256(stringify(&json!({
            "name": self.name,
            "lockSha256": self.packages.lock().sha256(),
            "hosts": hosts,
            "package": self.packages.main().name,
            "purpose": self.purpose,
            "version": self.gallery_version,
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Project {
        let lock = format!("garth==0.5.2 --hash=sha256:{}\nrequests==2.32.3 --hash=sha256:{}\n", "a".repeat(64), "b".repeat(64));
        let hosts = ["connect.example.org", "sso.example.org", "api.example.org"];
        serde_json::from_value(json!({ "name": "sleep_data", "package": "garth", "lock": lock, "hosts": hosts, "purpose": "Reads your sleep – \"well\"" })).unwrap()
    }

    /// How the digests are reckoned never changes: a page that was open before an update still agrees to what it shows.
    #[test]
    fn a_page_shows_it_with_what_a_yes_to_it_names() {
        let shown = serde_json::to_value(project().shown()).unwrap();
        assert_eq!(
            shown,
            json!({
                "name": "sleep_data",
                "package": "garth",
                "version": "0.5.2",
                "packages": [{ "name": "garth", "version": "0.5.2" }, { "name": "requests", "version": "2.32.3" }],
                "lockSha256": "d4757df89d33327c660c8361590160f17f5d07b1f4f15aea71f3df7dacf5b658",
                "hosts": ["connect.example.org", "sso.example.org", "api.example.org"],
                "purpose": "Reads your sleep – \"well\"",
                "digest": "aefed3e2b50d8a7e0d5555b2ecdf935e04ce34adfa711da1b0354292eec5dc14",
            })
        );
        assert_eq!(Project { gallery_version: Some(3), ..project() }.yes(), "ac68c6d57baa16279984741fa992e3a67e44bb5ba9913827319e2c170af017a9");
    }

    #[test]
    fn a_yes_is_to_all_that_was_shown_and_not_to_an_order() {
        let others = [
            Project { purpose: "Reads your mail".into(), ..project() },
            Project { gallery_version: Some(1), ..project() },
            Project { name: "sleep".try_into().unwrap(), ..project() },
            Project { hosts: serde_json::from_value(json!(["api.example.org"])).unwrap(), ..project() },
        ];
        assert!(others.iter().all(|other| other.yes() != project().yes()));
        let hosts = serde_json::from_value(json!(["api.example.org", "sso.example.org", "connect.example.org"])).unwrap();
        assert_eq!(Project { hosts, ..project() }.yes(), project().yes());
    }
}
