use rusqlite::types::{Assign, FromSql, FromSqlResult, ValueRef};
use rusqlite::{Row, ToSql};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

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
    /// The columns of `users` that [`Self::read`] reads.
    pub const COLUMNS: &str = "id, handle, name, created_at, kind, workspace_mode";

    /// From its [columns](Self::COLUMNS), the first of which is the `at`th.
    pub fn read(row: &Row<'_>, at: usize) -> rusqlite::Result<Self> {
        Ok(Self { id: row.get(at)?, handle: row.get(at + 1)?, name: row.get(at + 2)?, created_at: row.get(at + 3)?, kind: row.get(at + 4)?, workspace_mode: row.get(at + 5)? })
    }

    #[must_use]
    pub fn is_person(&self) -> bool {
        self.kind == Kind::Person
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "AccountKind")]
pub enum Kind {
    Person,
    /// It stands for a thing and never signs in: its managers act for it.
    Page,
}

impl ToSql for Kind {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        match self {
            Self::Person => "person",
            Self::Page => "page",
        }
        .to_sql(to)
    }
}

impl FromSql for Kind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Ok(if value.as_str()? == "page" { Self::Page } else { Self::Person })
    }
}

/// Where an account's board lives.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceMode {
    Hub,
    /// In a workspace that the server made.
    Provisioned,
    /// In one the person runs.
    Byo,
}

impl ToSql for WorkspaceMode {
    fn to_sql(&self, to: Assign<'_>) -> rusqlite::Result<()> {
        match self {
            Self::Hub => "hub",
            Self::Provisioned => "provisioned",
            Self::Byo => "byo",
        }
        .to_sql(to)
    }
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
#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "AccountUser")]
pub struct Named {
    pub handle: String,
    pub name: String,
}

impl From<Profile> for Named {
    fn from(Profile { handle, name, .. }: Profile) -> Self {
        Self { handle, name }
    }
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
