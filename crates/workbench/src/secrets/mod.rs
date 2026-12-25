//! Secrets: what a tile's scripts get and nobody else sees. Their values stay where the scripts run, in the workspace or
//! at a connector, which report the names to the hub.

mod workspace;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::Board;
use tilee_kit::{Answer, Refusal, Sent};
use tilee_rules::secrets::{MAX, SecretName, VALUE_MAX_BYTES};
use tilee_storage::Time;
use tilee_workspaces::Trigger;

use crate::sealed::{Limit, PublicKey, Sealed};

pub(crate) use workspace::{Archived, Secrets, routes};

/// A secret that is set: its name and since when, and never its value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Held {
    pub name: SecretName,
    pub updated_at: Time,
}

/// What a workspace or a connector says of its secrets. Anything more is refused, so that nothing else, such as a value by
/// mistake, is ever kept.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Report {
    pub secrets: Vec<Held>,
    pub public_key: PublicKey,
    /// That scripts and agents run as users of their own there. Only a workspace says it.
    #[serde(default, rename = "protected")]
    pub is_protected: bool,
}

impl Report {
    pub async fn read(sent: Sent) -> Answer<Self> {
        let mut report: Self = sent.json(64 * 1024).await?;
        if report.secrets.len() > MAX {
            return Err(Refusal::invalid("invalid_body", format!("secrets: at most {MAX} secrets")));
        }
        report.secrets.sort_by(|a, b| a.name.cmp(&b.name));
        if report.secrets.windows(2).any(|two| two[0].name == two[1].name) {
            return Err(Refusal::invalid("invalid_body", "secrets: each name at most once"));
        }
        Ok(report)
    }
}

/// Of the value of a secret, as the page encrypts it.
pub(crate) const VALUE: Limit = Limit { most: VALUE_MAX_BYTES + 16, too_large: ("secret_too_large", "a secret's value may have at most 8 KB"), invalid: "invalid_secret" };

/// The name of a secret in a path.
pub(crate) fn name(text: &str) -> Answer<SecretName> {
    SecretName::try_from(text).map_err(|why| {
        let why = why.to_string();
        // As a part of a sentence, which the message of an error is.
        let why = why.strip_prefix("A ").map_or_else(|| why.clone(), |rest| format!("a {rest}"));
        Refusal::invalid("invalid_name", why.trim_end_matches('.').to_owned())
    })
}

/// Whether one of this name would be one too many beside these.
pub(crate) fn is_full(held: &[Held], name: &SecretName) -> bool {
    held.len() >= MAX && !held.iter().any(|held| held.name == *name)
}

/// Has a workspace or a connector keep this value, which it alone can read.
pub(crate) fn sets(name: &SecretName, value: Sealed) -> Trigger {
    value.on(Trigger::new("secret-set")).with("name", name)
}

pub(crate) fn deletes(name: &SecretName) -> Trigger {
    Trigger::new("secret-delete").with("name", name)
}

/// The secrets that the tiles' scripts get, each with the tiles that use it: of those that run at this connector, or
/// without one of those that run in the workspace.
pub(crate) fn used(board: &Board, connector: Option<&str>) -> BTreeMap<String, Vec<String>> {
    let mut used: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (name, tile) in board.tiles.iter().map(|(name, tile)| (name, &tile.manifest)).filter(|(_, tile)| tile.runs_at.as_ref().map(|at| &*at.connector) == connector) {
        let (refresh, connect) = (tile.refresh.iter().flat_map(|refresh| &refresh.secrets), tile.connect.iter().flat_map(|connect| &connect.secrets));
        for secret in refresh.chain(connect) {
            let by = used.entry(secret.to_string()).or_default();
            if by.last().is_none_or(|last| *last != **name) {
                by.push(name.to_string());
            }
        }
    }
    used
}

/// Their names, for the workspace: an agent there writes scripts that use them.
pub(crate) fn names(held: &[Held]) -> Vec<Value> {
    held.iter().map(|held| json!({ "name": held.name })).collect()
}

/// A secret as its person sees it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Shown {
    #[serde(flatten)]
    held: Held,
    used_by: Vec<String>,
}

/// One that tiles use, and that is not set.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Wanted {
    name: String,
    #[serde(rename = "widgets")]
    tiles: Vec<String>,
}

/// The secrets that are set, with the tiles that use them, and those that are still wanted.
pub(crate) fn beside(held: Vec<Held>, mut used: BTreeMap<String, Vec<String>>) -> (Vec<Shown>, Vec<Wanted>) {
    let shown = held.into_iter().map(|held| Shown { used_by: used.remove(&*held.name).unwrap_or_default(), held }).collect();
    (shown, used.into_iter().map(|(name, tiles)| Wanted { name, tiles }).collect())
}
