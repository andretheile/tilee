//! Tiles whose newest version only their owner has, until they give it to everybody.
//!
//! What a workspace publishes is there for everybody at once. Not so a tile that is withheld: as long as it is, the
//! published board keeps the tile's two files as they were when that began, whatever comes, while the owner sees the new
//! ones in the draft. What the tile holds is the same for all of them.
//!
//! The owner ends it: the files that they saw go to everybody ([`Boards::give_out`]), or the tile becomes again what the
//! others have ([`Boards::goes_back`]). It also ends with the tile, and with the workspace.

use std::collections::BTreeMap;
use std::sync::Arc;

use rusqlite::params;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Caller, Everyone, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_storage::Text;

use crate::contents::unknown_tile;
use crate::edit::Edit;
use crate::shelf::Turn;
use crate::upload::Upload;
use crate::{Boards, View};

/// Since when a tile is withheld, and how it ends.
pub(crate) struct Withheld {
    since: Time,
    /// The state that the others have, in the history of the workspace; `None` when none was known.
    commit: Option<String>,
    /// The owner asked for that state again, and the workspace has not brought it yet.
    goes_back: bool,
}

/// What the owner's page is told of it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "TileWithheld")]
pub(crate) struct Told {
    since: Time,
    /// Whether the owner sees another version than the others.
    differs: bool,
    goes_back: bool,
    /// Whether the version of the others is known, to go back to.
    can_go_back: bool,
}

/// The tiles of an account that are withheld.
pub(crate) fn all(everyone: &Everyone<'_>, owner: &str) -> Answer<BTreeMap<TileName, Withheld>> {
    let mut all = everyone.db().prepare_cached("SELECT widget, since, commit_sha, goes_back FROM withheld_tiles WHERE owner_id = ?")?;
    let all = all.query_map([owner], |row| Ok((row.get::<_, String>(0)?, Withheld { since: row.get::<_, Text>(1)?.0, commit: row.get(2)?, goes_back: row.get(3)? })))?;
    let all = all.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(all.into_iter().filter_map(|(tile, withheld)| Some((tile.try_into().ok()?, withheld))).collect())
}

/// These are withheld no longer. Whether any of them was.
fn end<'a>(everyone: &Everyone<'_>, owner: &str, tiles: impl IntoIterator<Item = &'a TileName>) -> Answer<bool> {
    let mut end = everyone.db().prepare_cached("DELETE FROM withheld_tiles WHERE owner_id = ? AND widget = ?")?;
    let mut ended = 0;
    for tile in tiles {
        ended += end.execute([owner, &**tile])?;
    }
    Ok(ended > 0)
}

/// None of the account's is any longer.
pub(crate) fn end_all(everyone: &Everyone<'_>, owner: &str) -> Answer<()> {
    everyone.db().prepare_cached("DELETE FROM withheld_tiles WHERE owner_id = ?")?.execute([owner])?;
    Ok(())
}

fn no_longer() -> Refusal {
    Refusal::missing("not_withheld", "everybody has this version of the tile already")
}

impl Told {
    pub(crate) fn of(withheld: &Withheld, differs: bool) -> Self {
        Self { since: withheld.since, differs, goes_back: withheld.goes_back, can_go_back: withheld.commit.is_some() }
    }
}

impl Boards {
    /// What comes for this tile is the owner's alone from now on, until they give it to everybody. `also` is done in the
    /// same step. 409 `no_workspace` for a board that the hub keeps itself, on which nobody builds.
    pub async fn withhold<T: Send + 'static>(&self, caller: &Caller, tile: &TileName, also: impl FnOnce(&Everyone<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let commit = self.past_of(&caller.account, tile.clone()).await.ok().and_then(|past| past.newest());
        let (boards, caller, tile) = (self.clone(), caller.clone(), tile.clone());
        let withhold = self.0.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            if boards.is_on_hub(everyone, &caller.account)? {
                return Err(Refusal::conflict("no_workspace", "nobody builds on this board"));
            }
            // Where it is withheld already, the others have what they had then.
            let mut withhold = everyone.db().prepare_cached(
                "INSERT INTO withheld_tiles (owner_id, widget, since, commit_sha) VALUES (?, ?, ?, ?) ON CONFLICT (owner_id, widget) DO UPDATE SET goes_back = 0",
            )?;
            withhold.execute(params![&*caller.account, &*tile, Text(everyone.now()), commit])?;
            boards.tells_owner(everyone, &caller.account);
            also(everyone)
        });
        withhold.await
    }

    /// Gives everybody the version of the tile that its owner sees, which is the one with this `revision`; `also` is done in
    /// the same step.
    pub async fn give_out<T: Send + 'static>(&self, caller: &Caller, tile: &TileName, revision: &str, also: impl FnOnce(&Everyone<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let (boards, caller, tile, revision) = (self.clone(), caller.clone(), tile.clone(), revision.to_owned());
        self.to_its_end(async move {
            let turn = boards.0.shelf.turn(&caller.account).await?;
            let seen = turn.board(View::Draft).await?;
            match seen.tiles.get(&tile) {
                None => return Err(unknown_tile(&tile)),
                Some(now) if now.revision != revision => return Err(Refusal::conflict("tile_changed", "the tile is another one by now; look at it again")),
                Some(_) => {}
            }
            let texts = turn.texts(&boards.0.history).await?;
            let (Some(new), Some(mut published)) = (texts.draft.and_then(|draft| draft.tile(&tile)), texts.published) else { return Err(unknown_tile(&tile)) };
            published.put(&tile, new);
            let upload = turn.instead(View::Published, &published).await?;
            boards.0.space.fits(&caller.account, turn.size(View::Published).await?, upload.size()?).await?;
            let (on, by) = (boards.clone(), caller.clone());
            let given = boards.put(&turn, vec![(View::Published, upload)], move |everyone| {
                by.still(everyone)?;
                if !end(everyone, &by.account, [&tile])? {
                    return Err(no_longer());
                }
                on.tells_owner(everyone, &by.account);
                also(everyone).map(Some)
            });
            given.await?.ok_or_else(no_longer)
        })
        .await
    }

    /// The tile is no longer withheld if everybody has the same version of it. Nobody has another one after this than before.
    pub async fn ends_if_same(&self, caller: &Caller, tile: &TileName) -> Answer<()> {
        if self.is_seen_by_all(&caller.account, tile).await? {
            let (boards, caller, tile) = (self.clone(), caller.clone(), tile.clone());
            let ends = self.0.kit.change_all(move |everyone| {
                caller.still(everyone)?;
                boards.withholds_no_longer(everyone, &caller.account, &[tile])
            });
            ends.await?;
        }
        Ok(())
    }

    /// The withheld tiles of which only their owner has the newest version, each with its revision.
    pub async fn withheld(&self, account: &Arc<str>) -> Answer<Vec<(TileName, String)>> {
        let of = Arc::clone(account);
        let withheld = self.0.kit.look_at_all(move |everyone| all(everyone, &of)).await?;
        if withheld.is_empty() {
            return Ok(Vec::new());
        }
        let (draft, published) = (self.board(account, View::Draft).await?, self.board(account, View::Published).await?);
        let new = withheld.into_iter().filter(|(tile, withheld)| !withheld.goes_back && !draft.has_same(&published, tile));
        Ok(new.filter_map(|(tile, _)| draft.tiles.get(&tile).map(|new| (tile, new.revision.to_string()))).collect())
    }

    /// Has the workspace make the tile again what the others have, and says under which id the pages hear how that went; `None`
    /// where it is the same already. It is withheld until it is there. `also` is done once the workspace was asked.
    pub async fn goes_back(&self, caller: &Caller, tile: &TileName, also: impl FnOnce(&Everyone<'_>) -> Answer<()> + Send + 'static) -> Answer<Option<String>> {
        let account = Arc::clone(&caller.account);
        let withheld = self.0.kit.look_at_all(move |everyone| all(everyone, &account)).await?.remove(tile).ok_or_else(no_longer)?;
        let trigger = if self.is_seen_by_all(&caller.account, tile).await? {
            None
        } else {
            let state = withheld.commit.ok_or_else(|| Refusal::conflict("no_way_back", "the version that the others have is not in the history; choose one there"))?;
            Some(self.asks_back(&caller.account, tile, state).await?)
        };
        let (boards, caller, tile, is_over) = (self.clone(), caller.clone(), tile.clone(), trigger.is_none());
        let change = self.0.kit.change_all(move |everyone| {
            caller.still(everyone)?;
            if is_over {
                boards.withholds_no_longer(everyone, &caller.account, &[tile])?;
            }
            also(everyone)
        });
        change.await?;
        Ok(trigger)
    }

    async fn asks_back(&self, account: &Arc<str>, tile: &TileName, state: String) -> Answer<String> {
        // Noted before it is asked for, as it can be there at once.
        self.is_to_go_back(account, tile, true).await?;
        let restore = Edit::Restore { state, tile: Some(tile.clone()) };
        let asked = match self.0.workspaces.ask(account, restore.trigger(&[])?).await {
            Ok(asked) => asked,
            Err(why) => {
                self.is_to_go_back(account, tile, false).await?;
                return Err(why);
            }
        };
        let trigger = asked.id.clone();
        let (boards, account, tile) = (self.clone(), Arc::clone(account), tile.clone());
        asked.then(async move |outcome| {
            if let Err(error) = boards.went_back(&account, &tile, outcome.ok).await {
                boards.0.kit.log.warn("boards.not-back", &[("account", &format_args!("@{account}")), ("tile", &tile), ("error", &error)]);
            }
        });
        Ok(trigger)
    }

    /// The workspace said how it went.
    async fn went_back(&self, account: &Arc<str>, tile: &TileName, ok: bool) -> Answer<()> {
        if !ok {
            return self.is_to_go_back(account, tile, false).await;
        }
        // Otherwise it ends with the board that comes ([`Boards::withholds`]).
        if self.is_seen_by_all(account, tile).await? {
            let (boards, account, tile) = (self.clone(), Arc::clone(account), tile.clone());
            self.0.kit.change_all(move |everyone| boards.withholds_no_longer(everyone, &account, &[tile])).await?;
        }
        Ok(())
    }

    /// Whether the owner sees the same version of the tile as the others.
    async fn is_seen_by_all(&self, account: &Arc<str>, tile: &TileName) -> Answer<bool> {
        Ok(self.board(account, View::Draft).await?.has_same(&*self.board(account, View::Published).await?, tile))
    }

    async fn is_to_go_back(&self, account: &Arc<str>, tile: &TileName, goes: bool) -> Answer<()> {
        let (boards, account, tile) = (self.clone(), Arc::clone(account), tile.clone());
        let change = self.0.kit.change_all(move |everyone| {
            let mut set = everyone.db().prepare_cached("UPDATE withheld_tiles SET goes_back = ? WHERE owner_id = ? AND widget = ?")?;
            set.execute(params![goes, &*account, &*tile])?;
            boards.tells_owner(everyone, &account);
            Ok(())
        });
        change.await
    }

    /// Has a board that is to be published keep what the others have of each tile that is withheld. Gives those that are
    /// withheld no longer with it: they are gone, nobody had them, or they are again what they were.
    pub(crate) async fn withholds(&self, turn: &Turn<'_>, upload: &mut Upload) -> Answer<Vec<TileName>> {
        let account = Arc::clone(&turn.account);
        let withheld = self.0.kit.look_at_all(move |everyone| all(everyone, &account)).await?;
        if withheld.is_empty() {
            return Ok(Vec::new());
        }
        let published = turn.texts(&self.0.history).await?.published.unwrap_or_default();
        let mut over = Vec::new();
        for (tile, Withheld { goes_back, .. }) in withheld {
            match published.tile(&tile) {
                Some(kept) if upload.has(&tile) => {
                    if !upload.keeps(&tile, kept) && goes_back {
                        over.push(tile);
                    }
                }
                _ => over.push(tile),
            }
        }
        Ok(over)
    }

    /// The same step in which that board takes its place.
    pub(crate) fn withholds_no_longer(&self, everyone: &Everyone<'_>, account: &Arc<str>, tiles: &[TileName]) -> Answer<()> {
        if end(everyone, account, tiles)? {
            self.tells_owner(everyone, account);
        }
        Ok(())
    }

    /// The pages of the owner ask for their board again.
    fn tells_owner(&self, everyone: &Everyone<'_>, account: &Arc<str>) {
        let (kit, page) = (Arc::clone(&self.0.kit), Topic::Account(Arc::clone(account)));
        everyone.after(move || kit.live.tell(&page, &Event::new("board", &json!({ "view": View::Draft }))));
    }
}
