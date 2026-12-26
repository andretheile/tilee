//! What a person agreed to: a project at a commit or with a lock, as the hub keeps it and a workspace sets it up.

use serde::{Deserialize, Serialize, Serializer};

use super::{Address, Commit, FetchSecret, Hosts, Name, Packages};
use crate::hash::Sha256;

/// A project that the person agreed to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub name: Name,
    /// The hosts that its programs reach.
    pub hosts: Hosts,
    pub purpose: String,
    #[serde(flatten)]
    pub of: Of,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub enum Of {
    Repository(Repository),
    Packages(#[serde(serialize_with = "with_hash")] Packages),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    #[serde(rename = "url")]
    pub address: Address,
    pub commit: Commit,
    /// The one secret that may go to the repository's host.
    pub fetch_secret: Option<FetchSecret>,
}

impl Project {
    pub fn packages(&self) -> Option<&Packages> {
        if let Of::Packages(packages) = &self.of { Some(packages) } else { None }
    }

    pub fn repository(&self) -> Option<&Repository> {
        if let Of::Repository(repository) = &self.of { Some(repository) } else { None }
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

/// Packages for whoever sets them up: their lock, with its hash.
pub fn with_hash<S: Serializer>(packages: &Packages, serializer: S) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Whole<'a> {
        #[serde(flatten)]
        packages: &'a Packages,
        lock_sha256: Sha256,
    }
    Whole { packages, lock_sha256: packages.lock().sha256() }.serialize(serializer)
}
