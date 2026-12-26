//! What a run changes in tiles, and what it proposes for them. Both stand under its answer.
//!
//! The boards say so on the thread of that change. What is kept of it here is asked for right there, and so comes before
//! anything that the run does next, such as its end.

use std::collections::BTreeMap;
use std::sync::Arc;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::{Proposed, Standing, Stands, TileId, WritingRun, Written};
use tilee_channels::{Asker, Notice, NoticeTile};
use tilee_kit::{Answer, Everyone};
use tilee_rules::board::TileRef;
use tilee_rules::data_changes::Changes;
use tilee_storage::Json;
use tilee_storage::tiles::RunChanges;

use crate::Chat;
use crate::message::{UNDER, Under};
use crate::notices::{Entry, Facts};
use crate::run::Underway;

/// A tile whose contents a run changed.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub(crate) struct Changed {
    /// As the account's board names it.
    tile: TileRef,
    /// All that the run changed there, in short; `None` when that cannot be told.
    changes: Option<Changes>,
}

/// The same as a page gets it.
#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(rename = "RunContents")]
pub(crate) struct ChangedShown {
    #[schemars(flatten)]
    changed: Changed,
    /// Whether it was undone, or can no longer be. Left out while it can, as far as the hub knows.
    #[schemars(skip_serializing_if = "Option::is_none")]
    stands: Option<Undone>,
}

#[derive(JsonSchema)]
#[expect(dead_code, reason = "it only says so to the page")]
#[schemars(inline, rename_all = "lowercase")]
enum Undone {
    Back,
    Gone,
}

/// New contents for a tile that wait for the person's yes.
#[derive(Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[schemars(rename = "RunProposed")]
pub(crate) struct ProposedFor {
    id: i64,
    tile: TileRef,
}

impl Chat {
    pub(crate) fn hears_of_tiles(&self) {
        let chat = self.clone();
        self.kit.on(move |written: &Written| {
            let Some(WritingRun { account, id, changes }) = &written.run else { return };
            let changes = changes.as_ref().map(in_short);
            if *account == written.tile.owner {
                let tile = TileRef::from(&written.tile.name);
                chat.keeps(account, id, move |under| under.is_written(tile, changes));
            } else if written.writer.kept.is_some() {
                // Where the tile may not say who wrote into it, nothing else does either.
                chat.wrote_in_anothers(&written.tile, account, id, changes);
            }
        });
        let chat = self.clone();
        self.kit.on(move |Proposed { account, run, tile, id }: &Proposed| {
            let made = ProposedFor { id: *id, tile: tile.clone() };
            chat.keeps(account, run, move |under| {
                under.proposed.retain(|other| other.tile != made.tile);
                under.proposed.push(made);
            });
        });
    }

    fn wrote_in_anothers(&self, tile: &TileId, account: &Arc<str>, run: &Arc<str>, changes: Option<Option<Changes>>) {
        let (chat, tile, account, run) = (self.clone(), tile.clone(), Arc::clone(account), Arc::clone(run));
        // The thread of all accounts is where the run's end comes from too.
        drop(self.kit.look_at_all(move |everyone| {
            if let Some(tile) = named(everyone, &tile)? {
                chat.keeps(&account, &run, move |under| under.is_written(tile, changes));
            }
            Ok(())
        }));
    }

    /// Changes what is kept for the space under the answer of a run, while it goes.
    fn keeps(&self, account: &Arc<str>, run: &Arc<str>, change: impl FnOnce(&mut Under) + Send + 'static) {
        let (of, run) = (Arc::clone(account), Arc::clone(run));
        let kept = self.kit.change(account, move |own| {
            let Some((mut kept, _)) = Underway::of(own)?.take_going(&run) else { return Ok(()) };
            change(&mut kept.under);
            Ok(own.keep_run(Some(&Json::of(&kept)?), &[])?)
        });
        let kit = Arc::clone(&self.kit);
        self.kit.work.begin(async move {
            if let Err(refusal) = kept.await {
                kit.log.warn("run-not-kept", &[("account", &format_args!("@{of}")), ("error", &refusal)]);
            }
        });
    }

    /// What was proposed to a person and waits for their yes, for their bell.
    pub(crate) async fn waiting_proposals(&self, asker: &Asker) -> Answer<Vec<Entry>> {
        let mut waiting = Vec::new();
        for proposed in self.boards.proposed(&asker.account).await?.into_iter().filter(|proposed| matches!(proposed.state, Stands::Open | Stands::Changed)) {
            let title = match TileRef::try_from(&*proposed.tile) {
                Ok(tile) => self.boards.title(&asker.account, &tile, asker.language).await?,
                Err(_) => None,
            };
            let facts = Facts::ProposedData { tile: NoticeTile { widget: &proposed.tile, title: title.as_deref() }, proposed: &proposed };
            waiting.push(Notice::waiting(format!("proposed:{}", proposed.id), &facts).at(proposed.at));
        }
        Ok(waiting)
    }

    /// Says of each change under these messages of the account that it was undone, or can no longer be.
    pub(crate) async fn says_what_stands(&self, account: &Arc<str>, messages: &mut [Value]) -> Answer<()> {
        let mut tiles: BTreeMap<String, (Vec<String>, Vec<&mut Value>)> = BTreeMap::new();
        for message in messages {
            let Some(run) = message["run"].as_str().map(str::to_owned) else { continue };
            for changed in message.get_mut("contents").and_then(Value::as_array_mut).into_iter().flatten() {
                let Some(tile) = changed["tile"].as_str() else { continue };
                let (runs, all) = tiles.entry(tile.to_owned()).or_default();
                runs.push(run.clone());
                all.push(changed);
            }
        }
        for (tile, (runs, all)) in tiles {
            let Ok(tile) = TileRef::try_from(tile.as_str()) else { continue };
            for (changed, standing) in all.into_iter().zip(self.boards.standing(account, &tile, runs).await?) {
                match standing {
                    Standing::Stands => {}
                    Standing::Back => changed["stands"] = json!("back"),
                    Standing::Gone => changed["stands"] = json!("gone"),
                }
            }
        }
        Ok(())
    }
}

impl Under {
    /// A run wrote into a tile. `None` when nothing is kept of what it changed there, so that it cannot be undone.
    fn is_written(&mut self, tile: TileRef, changes: Option<Option<Changes>>) {
        let known = self.contents.iter().position(|changed| changed.tile == tile);
        match (changes, known) {
            (Some(changes), Some(at)) => self.contents[at].changes = changes,
            (Some(changes), None) if self.contents.len() < UNDER => self.contents.push(Changed { tile, changes }),
            (Some(_), None) | (None, None) => {}
            (None, Some(at)) => drop(self.contents.remove(at)),
        }
    }
}

fn in_short(RunChanges { changes }: &RunChanges) -> Option<Changes> {
    changes.as_ref()?.read().ok().map(Changes::in_short)
}

/// How everybody but its owner calls a tile; `None` once the owner is gone.
fn named(everyone: &Everyone<'_>, tile: &TileId) -> Answer<Option<TileRef>> {
    Ok(everyone.handle(&tile.owner)?.and_then(|handle| format!("@{handle}/{}", tile.name).as_str().try_into().ok()))
}
