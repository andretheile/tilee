//! What another version of a tile changes, as the page says it before somebody agrees: names, hosts and numbers, never
//! what a file does.

use schemars::JsonSchema;
use serde::Serialize;
use tilee_rules::taken::{Facts, Script};

#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    /// Its page is another one.
    page: bool,
    scripts: Vec<ChangedScript>,
    secrets_added: Vec<String>,
    secrets_removed: Vec<String>,
    hosts_added: Vec<String>,
    /// It keeps what it holds in another form.
    data_version: Option<FromTo>,
}

#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(rename = "TileUpdateScript")]
struct ChangedScript {
    path: String,
    kind: Script,
    change: Change,
}

/// What becomes of something.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
pub enum Change {
    Added,
    Changed,
    Removed,
}

#[derive(Debug, PartialEq, Serialize, JsonSchema)]
#[schemars(inline)]
struct FromTo {
    from: i64,
    to: i64,
}

impl Changes {
    /// Whether this script comes, or becomes another one.
    pub fn brings(&self, path: &str) -> bool {
        self.scripts.iter().any(|script| script.path == path && script.change != Change::Removed)
    }

    pub fn between(now: &Facts, next: &Facts) -> Self {
        let mut scripts: Vec<_> = now.scripts.keys().chain(next.scripts.keys()).collect();
        scripts.sort();
        scripts.dedup();
        let changed = |path: &String| {
            let change = match (now.scripts.get(path), next.scripts.get(path)) {
                (None, Some(_)) => Change::Added,
                (Some(_), None) => Change::Removed,
                (before, after) if before != after => Change::Changed,
                _ => return None,
            };
            Some(ChangedScript { path: path.clone(), kind: Script::named(path)?, change })
        };
        Self {
            page: now.page != next.page,
            scripts: scripts.into_iter().filter_map(changed).collect(),
            secrets_added: next.secrets.difference(&now.secrets).cloned().collect(),
            secrets_removed: now.secrets.difference(&next.secrets).cloned().collect(),
            hosts_added: next.hosts.difference(&now.hosts).cloned().collect(),
            data_version: (next.data_version > now.data_version).then_some(FromTo { from: now.data_version, to: next.data_version }),
        }
    }
}
