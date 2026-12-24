use rusqlite::types::{FromSql, FromSqlResult, ValueRef};
use rusqlite::{Connection, Row};
use serde::Serialize;

/// Who an account is.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// What everything that is kept for the account names it by; for the hub alone.
    pub id: String,
    /// Its name in addresses, `anna` for `@anna`.
    pub handle: String,
    pub name: String,
    pub created_at: String,
    pub kind: Kind,
    pub workspace_mode: WorkspaceMode,
}

impl Profile {
    /// From the columns `id`, `handle`, `name`, `created_at`, `kind` and `workspace_mode` of `users`, the first of
    /// which is the `at`th.
    pub(super) fn read(row: &Row<'_>, at: usize) -> rusqlite::Result<Self> {
        Ok(Self { id: row.get(at)?, handle: row.get(at + 1)?, name: row.get(at + 2)?, created_at: row.get(at + 3)?, kind: row.get(at + 4)?, workspace_mode: row.get(at + 5)? })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Person,
    /// It stands for a thing and never signs in: its managers act for it.
    Page,
}

impl FromSql for Kind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(if value.as_str()? == "page" { Self::Page } else { Self::Person })
    }
}

/// Where an account's board lives.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceMode {
    Hub,
    /// In a workspace that the server made.
    Provisioned,
    /// In one the person runs.
    Byo,
}

impl FromSql for WorkspaceMode {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(match value.as_str()? {
            "hub" => Self::Hub,
            "byo" => Self::Byo,
            _ => Self::Provisioned,
        })
    }
}

/// An account as others are told of it.
#[derive(Debug, Serialize)]
pub struct Named {
    pub handle: String,
    pub name: String,
}

/// The same with its id, for the hub alone.
#[derive(Debug, Serialize)]
pub struct Known {
    pub id: String,
    #[serde(flatten)]
    pub named: Named,
}

impl Known {
    /// From the columns `id`, `handle` and `name` of `users`, the first of which is the `at`th.
    pub(super) fn read(row: &Row<'_>, at: usize) -> rusqlite::Result<Self> {
        Ok(Self { id: row.get(at)?, named: Named { handle: row.get(at + 1)?, name: row.get(at + 2)? } })
    }
}

/// The handles that nobody can take, besides those shorter than three letters: the server has something of its own
/// at such an address, or it is what a part of it is called. An account that has one keeps it, without a page.
const RESERVED: &[&str] = &[
    "api",
    "p",
    "s",
    "w",
    "a",
    "assets",
    "invite",
    "reset",
    "shared",
    "lists",
    "widget",
    "settings",
    "library",
    "explore",
    "admin",
    "login",
    "logout",
    "about",
    "help",
    "static",
    "favicon.ico",
    "robots.txt",
    "local",
    "welcome",
    "forgot",
    "privacy",
    "hub",
    "embed",
    "provisioner",
    "workspace",
    "board",
    "traefik",
    "gallery",
    "signup",
    "hilfe",
    "imprint",
    "impressum",
    "terms",
    "nutzungsbedingungen",
];

/// Has them as the table `reserved` of this connection.
pub(super) fn reserve(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TEMP TABLE reserved (handle TEXT PRIMARY KEY) WITHOUT ROWID, STRICT;")?;
    let mut reserve = db.prepare("INSERT INTO reserved VALUES (?)")?;
    for handle in RESERVED {
        reserve.execute([handle])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reserved_handles_are_those_of_every_part() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../../../docs/test-vectors/handles.json")).unwrap();
        let mut reserved = RESERVED.to_vec();
        reserved.sort_unstable();
        assert_eq!(serde_json::json!(reserved), cases["reserved"]);
    }
}
