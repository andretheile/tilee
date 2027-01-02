//! How the tiles of a board stand, for whoever tells their person or the assistant of it.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{Value, json};
use tilee_boards::Board;
use tilee_kit::{Answer, Time};
use tilee_rules::manifest::Does;
use tilee_rules::names::TileName;

use crate::secrets::Held;
use crate::{Workbench, connectors, projects, refresh};

/// How a tile stands.
#[derive(Clone, Debug, PartialEq)]
pub struct Stand {
    /// How its script did last; `None` for a tile that has none to refresh it.
    pub refresh: Option<Refreshed>,
    /// A step of its setup is still to be done.
    pub setup_waits: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Refreshed {
    /// Whether it went well; `None` while it has not run.
    pub ok: Option<bool>,
    pub at: Option<Time>,
}

impl Workbench {
    /// How the account's own tiles stand that can be shown, by what is on this board of it.
    pub async fn stands(&self, account: &str, board: &Board) -> Answer<BTreeMap<TileName, Stand>> {
        let tiles: Vec<_> = board.tiles.iter().filter(|(_, tile)| !tile.manifest.setup.is_empty()).map(|(name, _)| name.to_string()).collect();
        // Most boards have nothing to set up.
        let secrets = if tiles.is_empty() { SecretsOf::default() } else { self.secrets_of(account).await? };
        let look = self.kit.look(account, move |own| {
            let marks = own.setup_marks(&tiles)?.into_iter().map(|(tile, marks)| Ok((tile, json!({ "setup": marks.read::<Value>()? })))).collect::<Answer<HashMap<_, _>>>()?;
            let set_up = if tiles.is_empty() { HashSet::new() } else { projects::set_up(own)? };
            Ok((refresh::last_runs(own)?, marks, set_up))
        });
        let (mut runs, marks, set_up) = look.await?;
        let stands = board.tiles.iter().map(|(name, tile)| {
            let refresh = tile.manifest.refresh.as_ref().map(|_| runs.remove(name).unwrap_or_default());
            let open = tile.manifest.open_steps(marks.get(&**name).unwrap_or(&Value::Null));
            // No mark says of these that they are done, but what they are about.
            let setup_waits = open.iter().any(|step| match &step.does {
                Does::Secret(secret) => !secrets.has(name, secret),
                Does::Settings => !tile.manifest.project.as_ref().is_some_and(|project| set_up.contains(&**project)),
                Does::Connect | Does::Job(_) | Does::Receive => true,
            });
            (name.clone(), Stand { refresh, setup_waits })
        });
        Ok(stands.collect())
    }

    async fn secrets_of(&self, account: &str) -> Answer<SecretsOf> {
        let tiles = self.connectors.stands(account).await?.into_iter().filter(|(_, stand)| stand.id.is_some()).map(|(tile, stand)| (tile, stand.connector)).collect();
        let of = account.to_owned();
        let connectors = self.kit.look_at_all(move |everyone| connectors::held(everyone, &of)).await?.into_iter().collect();
        Ok(SecretsOf { workspace: self.secrets.state(account).await?.held(), connectors, tiles })
    }
}

/// The secrets that are set, where the scripts of the tiles run.
#[derive(Default)]
struct SecretsOf {
    workspace: Vec<Held>,
    connectors: HashMap<String, Vec<Held>>,
    /// The tiles that run at a connector that the account has.
    tiles: HashMap<TileName, String>,
}

impl SecretsOf {
    fn has(&self, tile: &TileName, secret: &str) -> bool {
        let there = self.tiles.get(tile).and_then(|connector| self.connectors.get(connector)).unwrap_or(&self.workspace);
        there.iter().any(|held| *held.name == *secret)
    }
}
