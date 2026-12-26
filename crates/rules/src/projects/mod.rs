//! A project of a workspace: a program of somebody else's that a person agreed to have there, beside their tiles. It
//! is a repository at a commit, or packages of PyPI that a [`Lock`] names.
//!
//! Nothing of it is fetched for good before the person's yes. A workspace's runner asks for that with a [`Request`],
//! which holds only what the hub takes, and the hub shows the person what it says.

pub mod agreed;
pub mod contract;
mod lock;
mod request;

use std::fmt;

use url::Url;

use crate::addresses::is_host_label;
use crate::checked::{Not, checked_text};
use crate::text::{is_space, units};

pub use lock::{Changes, Lock, Locked, Moved, NoLock, NoMain, PackageName, Packages};
pub use request::{ChangedFile, FetchSecret, History, Kind, Licence, List, LockFile, NoText, Of, Repository, Request, Subject, Text};

/// The most projects a workspace holds. Each is a user of the workspace's image, a service that runs all the time, a
/// rule of the packet filter and a port of the proxy.
pub const MAX: usize = 4;

checked_text! {
    /// A project's name, which is also its schema's in the workspace's database: 1 to 32 small letters, digits and
    /// `_`, the first a letter, and none that the database keeps for itself.
    #[schemars(rename = "ProjectName")]
    Name, check_name, NoName
}

/// Why a text is no project's name.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoName {
    #[error("a project name is lower-case letters, digits and _, starting with a letter, at most 32 characters")]
    Form,
    #[error("\"{0}\" is reserved and cannot be a project's name")]
    Reserved(String),
}

fn check_name(name: &str) -> Result<(), NoName> {
    let is_one = name.len() <= 32 && name.starts_with(|c: char| c.is_ascii_lowercase()) && name.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'));
    if !is_one {
        return Err(NoName::Form);
    }
    if matches!(name, "public" | "board" | "information_schema") || name.starts_with("pg_") {
        return Err(NoName::Reserved(name.to_owned()));
    }
    Ok(())
}

checked_text! {
    /// A host that a project may reach, in small letters, or `*.` and a name, for that name and every one below it.
    /// Its last part starts with a letter, so an address of a machine is none.
    Host, check_host, Not
}

fn check_host(host: &str) -> Result<(), Not> {
    let name = host.strip_prefix("*.").unwrap_or(host);
    let has_domain = name.rsplit_once('.').is_some_and(|(_, last)| last.starts_with(|c: char| c.is_ascii_lowercase()));
    if has_domain && host.len() <= 253 && name.split('.').all(is_host_label) { Ok(()) } else { Err(Not("a host name")) }
}

impl Host {
    /// Whether it stands for a host of this name, in small letters.
    pub fn is_for(&self, name: &str) -> bool {
        self.strip_prefix("*.").map_or(**self == *name, |above| name.strip_suffix(above).is_some_and(|below| below.is_empty() || below.ends_with('.')))
    }
}

/// The hosts that a project's programs reach, in the order a person is shown them, each once. Two lists of the same
/// hosts are equal, whatever their order.
#[derive(Clone, Debug, Default, Eq, serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(try_from = "Vec<Host>")]
#[schemars(inline)]
pub struct Hosts(Vec<Host>);

impl Hosts {
    pub const MAX: usize = 20;
}

impl TryFrom<Vec<Host>> for Hosts {
    type Error = Not;

    fn try_from(all: Vec<Host>) -> Result<Self, Not> {
        let mut hosts = Vec::with_capacity(all.len().min(Self::MAX));
        for host in all {
            if !hosts.contains(&host) {
                if hosts.len() == Self::MAX {
                    return Err(Not("a list of at most 20 hosts"));
                }
                hosts.push(host);
            }
        }
        Ok(Self(hosts))
    }
}

impl PartialEq for Hosts {
    fn eq(&self, other: &Self) -> bool {
        self.len() == other.len() && self.iter().all(|host| other.contains(host))
    }
}

impl std::ops::Deref for Hosts {
    type Target = [Host];

    fn deref(&self) -> &[Host] {
        &self.0
    }
}

checked_text! {
    /// A commit named in full: the 40 hex digits of a SHA-1, or the 64 of a SHA-256.
    Commit, check_commit, Not
}

fn check_commit(commit: &str) -> Result<(), Not> {
    let is_one = matches!(commit.len(), 40 | 64) && commit.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if is_one { Ok(()) } else { Err(Not("a full commit")) }
}

/// Where a repository is: `https://<host>/<owner>/<repository>`, written in one way however somebody typed it.
#[derive(Clone, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(rename = "RepositoryAddress")]
pub struct Address(String);

/// Why a text is no address of a repository, in words for whoever builds with it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum NoAddress {
    #[error("a repository is named by https://<host>/<path>: no other scheme, no user or password in it, no port but 443")]
    Form,
    #[error("a repository is named by its host name, not an address")]
    Host,
    #[error("the path of the address is /<owner>/<repository>, of letters, digits and . _ ~ -")]
    Path,
}

impl Address {
    const SCHEME: &'static str = "https://";

    /// The one host that the repository is fetched from.
    pub fn host(&self) -> &str {
        self[Self::SCHEME.len()..].split_once('/').map_or("", |(host, _)| host)
    }
}

impl TryFrom<&str> for Address {
    type Error = NoAddress;

    fn try_from(typed: &str) -> Result<Self, NoAddress> {
        if units(typed) > 300 || typed.contains(|c| is_space(c) || c == '\0') {
            return Err(NoAddress::Form);
        }
        let url = Url::parse(typed).map_err(|_| NoAddress::Form)?;
        // A URL has no port when it is the scheme's own.
        let more = [url.username(), url.password().unwrap_or(""), url.query().unwrap_or(""), url.fragment().unwrap_or("")];
        if url.scheme() != "https" || url.port().is_some() || more != [""; 4] {
            return Err(NoAddress::Form);
        }
        let host = url.host_str().and_then(|host| Host::try_from(host).ok()).filter(|host| !host.starts_with("*.")).ok_or(NoAddress::Host)?;
        let path = url.path().trim_end_matches('/');
        let is_part = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b));
        let parts = path.strip_prefix('/').ok_or(NoAddress::Path)?;
        if !parts.contains('/') || !parts.split('/').all(is_part) {
            return Err(NoAddress::Path);
        }
        Ok(Self(format!("{}{host}{path}", Self::SCHEME)))
    }
}

impl TryFrom<String> for Address {
    type Error = NoAddress;

    fn try_from(typed: String) -> Result<Self, NoAddress> {
        Self::try_from(&*typed)
    }
}

impl From<Address> for String {
    fn from(address: Address) -> Self {
        address.0
    }
}

impl std::ops::Deref for Address {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.pad(&self.0)
    }
}

/// Whether a text is 1 to `max` letters, digits and characters of `more`.
fn is_word(text: &str, max: usize, more: &[u8]) -> bool {
    (1..=max).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || more.contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_a_schemas_and_none_of_the_databases_own() {
        for good in ["a", "coach", "p_1", "pgx", "boards", &"a".repeat(32)] {
            assert!(Name::try_from(good).is_ok(), "{good}");
        }
        for bad in ["", "1a", "_a", "Coach", "a-b", "ä", "a\n", &"a".repeat(33)] {
            assert_eq!(Name::try_from(bad), Err(NoName::Form), "{bad}");
        }
        for reserved in ["public", "board", "information_schema", "pg_toast", "pg_"] {
            assert_eq!(Name::try_from(reserved).unwrap_err().to_string(), format!("\"{reserved}\" is reserved and cannot be a project's name"));
        }
    }

    #[test]
    fn a_host_is_a_name_and_no_machines_address() {
        for good in ["api.example.com", "*.example.com", "a.b", "xn--bcher-kva.example", "1.a"] {
            assert!(Host::try_from(good).is_ok(), "{good}");
        }
        let long = format!("{}com", "abcdefghi.".repeat(26));
        for bad in ["", "example", "*.example", "*", "*.", "127.0.0.1", "[::1]", "a.1b", "A.example", "a..b", ".a.b", "a.b.", "-a.b", "a-.b", "a.*.b", "a.b:443", "a.b\n", &long] {
            assert!(Host::try_from(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_host_stands_for_itself_or_for_all_below_it() {
        let is_for = |host: &str, name| Host::try_from(host).unwrap().is_for(name);
        assert!(is_for("api.example.com", "api.example.com") && is_for("*.example.com", "a.b.example.com") && is_for("*.example.com", "example.com"));
        assert!(!is_for("api.example.com", "a.api.example.com") && !is_for("*.example.com", "badexample.com") && !is_for("*.example.com", "example.com.evil.net"));
    }

    #[test]
    fn hosts_are_a_set_that_keeps_its_order() {
        let hosts = |names: &[&str]| Hosts::try_from(names.iter().map(|name| Host::try_from(*name).unwrap()).collect::<Vec<_>>());
        let two = hosts(&["b.example", "a.example", "b.example"]).unwrap();
        assert_eq!(serde_json::to_string(&two).unwrap(), r#"["b.example","a.example"]"#);
        assert_eq!(two, hosts(&["a.example", "b.example"]).unwrap());
        assert_ne!(two, hosts(&["a.example"]).unwrap());
        assert_ne!(two, hosts(&["a.example", "c.example"]).unwrap());
        let many: Vec<String> = (0..=Hosts::MAX).map(|n| format!("h{n}.example")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        assert!(hosts(&many[1..]).is_ok());
        assert!(hosts(&many).is_err());
    }

    #[test]
    fn a_repositorys_address_is_written_in_one_way() {
        let read = |typed: &str| Address::try_from(typed).map(String::from);
        for (typed, written) in [
            ("https://github.com/anna/coach", "https://github.com/anna/coach"),
            ("https://GitHub.com:443/Anna/Coach.git//", "https://github.com/Anna/Coach.git"),
            ("https://git.example/a/b/../c?#", "https://git.example/a/c"),
            ("https://bücher.example/a/b", "https://xn--bcher-kva.example/a/b"),
        ] {
            assert_eq!(read(typed).as_deref(), Ok(written), "{typed}");
        }
        for (typed, why) in [
            ("http://github.com/a/b", NoAddress::Form),
            ("git@github.com:a/b", NoAddress::Form),
            ("https://anna@github.com/a/b", NoAddress::Form),
            ("https://anna:x@github.com/a/b", NoAddress::Form),
            ("https://github.com:8443/a/b", NoAddress::Form),
            ("https://github.com/a/b?ref=c", NoAddress::Form),
            ("https://github.com/a/b#c", NoAddress::Form),
            ("https://github.com/a/b c", NoAddress::Form),
            ("https://10.0.0.1/a/b", NoAddress::Host),
            ("https://1.1/a/b", NoAddress::Host),
            ("https://[::1]/a/b", NoAddress::Host),
            ("https://localhost/a/b", NoAddress::Host),
            ("https://*.example.com/a/b", NoAddress::Host),
            ("https://github.com/a", NoAddress::Path),
            ("https://github.com/", NoAddress::Path),
            ("https://github.com/a//b", NoAddress::Path),
            ("https://github.com/a/%62%20", NoAddress::Path),
        ] {
            assert_eq!(read(typed), Err(why), "{typed}");
        }
        assert_eq!(read(&format!("https://github.com/a/{}", "b".repeat(300))), Err(NoAddress::Form));
        assert_eq!(Address::try_from("https://GitHub.com/a/b").unwrap().host(), "github.com");
    }
}
