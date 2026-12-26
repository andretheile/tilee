//! What a server is called.

use std::fmt;

use rusqlite::types::{Assign, FromSql, FromSqlError, FromSqlResult, ToSql, ValueRef};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The longest name DNS has.
const LONGEST: usize = 253;
const HTTPS: u16 = 443;

/// A server's name: the host of its address in lower-case ASCII, with its port when that is not 443.
/// Two servers are the same if and only if their names are the same text.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String", into = "String")]
#[schemars(inline)]
pub struct ServerName(String);

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
#[error("not the name of a server")]
pub struct NotAName;

impl ServerName {
    /// Takes a name only in the one form it is written in: what would have to be changed first is none.
    pub fn parse(text: &str) -> Result<Self, NotAName> {
        let (host, port) = match text.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (text, None),
        };
        let written = |port: &str| port.parse::<u16>().is_ok_and(|n| n != 0 && n != HTTPS && n.to_string() == port);
        // A last label of digits makes it an address of IPv4, which has no owner that a certificate names.
        let named = host.len() <= LONGEST && host.split('.').all(is_label) && !host.rsplit('.').next().is_some_and(|last| last.bytes().all(|b| b.is_ascii_digit()));
        if named && port.is_none_or(written) { Ok(Self(text.to_owned())) } else { Err(NotAName) }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

fn is_label(label: &str) -> bool {
    let inside = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    (1..=63).contains(&label.len()) && label.bytes().all(inside) && !label.starts_with('-') && !label.ends_with('-')
}

impl fmt::Display for ServerName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl ToSql for ServerName {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        self.0.to_sql(to)
    }
}

impl FromSql for ServerName {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Self::parse(value.as_str()?).map_err(FromSqlError::other)
    }
}

impl TryFrom<String> for ServerName {
    type Error = NotAName;

    fn try_from(text: String) -> Result<Self, NotAName> {
        Self::parse(&text)
    }
}

impl From<ServerName> for String {
    fn from(name: ServerName) -> Self {
        name.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_has_one_form() {
        for good in ["tilee.app", "home.example:8443", "localhost:4400", "xn--mller-kva.example", "a-b.c1.example", "tilee.app:80"] {
            assert_eq!(ServerName::parse(good).map(String::from), Ok(good.to_owned()));
        }
        let long = format!("{}.example", "a".repeat(64));
        for bad in [
            "",
            "Tilee.app",
            "tilee.app:443",
            "tilee.app:0",
            "tilee.app:08443",
            "tilee.app:99999",
            "tilee.app:",
            "tilee..app",
            "tilee.app.",
            ".app",
            "-a.example",
            "a-.example",
            "müller.example",
            "192.168.1.5",
            "10.0.0.1:8443",
            "[::1]",
            "::1",
            "a b.example",
            "a_b.example",
            "andi@tilee.app",
            "tilee.app/x",
            "https://tilee.app",
            &long,
        ] {
            assert_eq!(ServerName::parse(bad), Err(NotAName), "{bad}");
        }
    }
}
