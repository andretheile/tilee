//! What a workspace says of a table of its database, and what an assistant may do with one.

use std::collections::BTreeSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_rules::hash::Sha256;
use tilee_rules::projects::List;
use tilee_rules::text::units;

/// The name of a table that can be asked for.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String")]
pub(super) struct TableName(String);

impl TryFrom<String> for TableName {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, Self::Error> {
        let is_word = name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') && !name.starts_with(|c: char| c.is_ascii_digit());
        if is_word && (1..=63).contains(&name.len()) { Ok(Self(name)) } else { Err("a table name is letters, digits and underscores, at most 63, not starting with a digit") }
    }
}

impl std::ops::Deref for TableName {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

/// What an assistant may do to the rows of a table.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(rename = "TableRight")]
pub(super) enum Right {
    Insert,
    Update,
    Delete,
}

/// One of them at least, always in the same order.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "BTreeSet<Right>")]
#[schemars(inline)]
pub(super) struct Rights(BTreeSet<Right>);

impl TryFrom<BTreeSet<Right>> for Rights {
    type Error = &'static str;

    fn try_from(rights: BTreeSet<Right>) -> Result<Self, Self::Error> {
        if rights.is_empty() { Err("name at least one right: insert, update or delete") } else { Ok(Self(rights)) }
    }
}

impl From<Rights> for BTreeSet<Right> {
    fn from(Rights(rights): Rights) -> Self {
        rights
    }
}

/// A text of a workspace, of at most `MAX` characters. A page shows it as it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(try_from = "String")]
#[schemars(inline)]
pub(super) struct Short<const MAX: usize>(String);

impl<const MAX: usize> TryFrom<String> for Short<MAX> {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        if units(&text) <= MAX { Ok(Self(text)) } else { Err(format!("a text has more than {MAX} characters")) }
    }
}

/// What the database says of a table. A person reads all of it before they say yes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TableFacts")]
pub(super) struct Facts {
    table: TableName,
    pub exists: bool,
    /// Its number in the database: another table under the same name has another.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oid: Option<u32>,
    /// `table`, `partitioned table`, `view`, ….
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<Short<40>>,
    /// As the database estimates it; -1 while it did not.
    #[serde(skip_serializing_if = "Option::is_none")]
    rows: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    columns: Option<List<Column, 200>>,
    /// Rules on it, tables below it, and the keys by which other tables change with it. The workspace opens no table that
    /// has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    rules: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<List<Short<128>, 20>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cascades: Option<List<Cascade, 20>>,
    /// The digest of its columns, all of them.
    #[serde(skip_serializing_if = "Option::is_none")]
    shape: Option<Sha256>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TableColumn")]
struct Column {
    name: Short<128>,
    r#type: Short<64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "TableCascade")]
struct Cascade {
    from: Short<128>,
    on: On,
    action: Action,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum On {
    Delete,
    Update,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum Action {
    Cascade,
    #[serde(rename = "set null")]
    SetNull,
    #[serde(rename = "set default")]
    SetDefault,
}

/// Which table it is: rights are given to this one alone, and not to a name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Identity {
    pub oid: u32,
    pub shape: Sha256,
}

impl Facts {
    /// `None`: the workspace says of no table which one it is.
    pub fn identity(&self) -> Option<Identity> {
        Some(Identity { oid: self.oid?, shape: self.shape.clone()? })
    }

    /// Names the question whether an assistant gets these rights here, by all that is shown of it but the number of rows.
    pub fn digest(&self, rights: &Rights) -> Sha256 {
        #[derive(Serialize)]
        struct Asked<'a> {
            rights: &'a Rights,
            facts: Facts,
        }
        Sha256::of(serde_json::json!(Asked { rights, facts: Self { rows: None, ..self.clone() } }).to_string())
    }
}
