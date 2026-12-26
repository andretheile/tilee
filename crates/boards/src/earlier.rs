//! What a tile held before its last changes, and putting that back.
//!
//! Earlier contents hold what somebody deleted. So the tile's owner alone learns that there are some, and no answer has the
//! contents themselves. To put them back is a write as any other, by whoever asks for it, and can be undone itself.

use std::sync::Arc;

use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::{Answer, Own, Refusal, Time};
use tilee_rules::board::TileRef;
use tilee_rules::data_changes::Changes;
use tilee_storage::Json;
use tilee_storage::sharing::Told;
use tilee_storage::tiles::{self, Kind};

use crate::contents::{Base, Data, New, Writer, Written};
use crate::{Boards, TileId, View};

/// What a tile held before its last changes.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "EarlierContentsResponse")]
pub(crate) struct History {
    widget: String,
    /// The version of what is there now, from which something earlier is put back.
    updated_at: Option<Time>,
    /// The form that the tile reads now.
    data_version: Option<i64>,
    /// Null when it is not known who wrote what is there.
    present: Option<Present>,
    /// The newest first.
    earlier: Vec<Earlier>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(inline)]
struct Present {
    writer: ToldWriter,
    /// Which of the earlier contents it replaced, if they are kept.
    replaced: Option<i64>,
}

/// Contents without the contents themselves, with the change that replaced them.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "EarlierContents")]
struct Earlier {
    id: i64,
    stored_at: Time,
    writer: ToldWriter,
    data_version: Option<i64>,
    /// The tile may not show them correctly, so that putting them back needs a second yes.
    other_version: bool,
    /// The change that replaced them.
    change: Change,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
struct Change {
    /// When it began, and when it ended: what somebody writes in a row is one change.
    at: Time,
    until: Time,
    writer: ToldWriter,
    /// It put earlier contents back: when those had been stored.
    put_back: Option<Time>,
    /// Null when it cannot be told.
    #[schemars(with = "Option<Changes>")]
    changes: Option<Json>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ContentsWriter")]
struct ToldWriter {
    kind: Kind,
    /// The owner, or what acts for them.
    own: bool,
    by: Option<Told>,
}

/// How something that a run changed in a tile stands now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// It is there still, as far as is known before it is undone.
    Stands,
    /// What was there before is there again.
    Back,
    /// Nothing is kept of it, or the tile is no longer the person's to change.
    Gone,
}

impl Boards {
    pub(crate) async fn history_of(&self, tile: &TileId) -> Answer<History> {
        let form = self.form(tile, View::Draft).await?;
        let name = tile.name.clone();
        let kept = self.0.kit.look(&tile.owner, move |own| Ok(own.history(&name)?)).await?;
        let tile = tile.clone();
        let look = self.0.kit.look_at_all(move |everyone| {
            let told = |writer: tiles::Writer| {
                let by = writer.by.map(|person| everyone.writer(&tile.owner, &tile.name, &person)).transpose()?;
                Ok::<_, Refusal>(ToldWriter { kind: writer.kind, own: !writer.other, by: by.and_then(|writer| writer.told) })
            };
            let present = kept.present.map(|present| Ok::<_, Refusal>(Present { writer: told(present.writer)?, replaced: present.replaced })).transpose()?;
            let earlier = kept.earlier.into_iter().map(|tiles::Earlier { id, stored_at, writer, data_version, change }| {
                let tiles::Change { at, until, writer: changer, put_back, changes } = change;
                let change = Change { at, until, writer: told(changer)?, put_back, changes };
                Ok::<_, Refusal>(Earlier { id, stored_at, writer: told(writer)?, data_version, other_version: is_other(data_version, form), change })
            });
            Ok(History { widget: tile.name.to_string(), updated_at: kept.updated_at, data_version: form, present, earlier: earlier.collect::<Answer<_>>()? })
        });
        look.await
    }

    /// Deletes all that a tile held before, and answers how much there was.
    pub(crate) async fn forget_earlier(&self, tile: &TileId) -> Answer<usize> {
        let name = tile.name.clone();
        self.0.kit.change(&tile.owner, move |own| Ok(own.drop_earlier(&name)?)).await
    }

    /// Puts earlier contents back in the place of `now`: 404 `not_kept` when they are gone, and
    /// 409 `other_version` when they may have another form than the tile reads, unless `other_form` allows it.
    pub(crate) async fn put_back(&self, writer: &Writer, tile: &TileId, id: i64, now: Base, other_form: bool) -> Answer<Arc<Written>> {
        let name = tile.name.clone();
        self.write_new(writer, tile, move |own, form| kept(own, &name, id, now, form, other_form)).await
    }

    /// Undoes what a run changed in a tile: any run for its owner, and for somebody else one of their own. Refused as
    /// putting back is, and with 409 `changed` when somebody changed the tile since.
    pub async fn undo(&self, writer: &Writer, tile: &TileId, run: &str, other_form: bool) -> Answer<Arc<Written>> {
        let (name, by, run) = (tile.name.clone(), writer.somebody_else(tile), run.to_owned());
        self.write_new(writer, tile, move |own, form| undone(own, &name, &run, by.as_deref(), form, other_form)).await
    }

    /// Undoes the last change of a tile, if the assistant of the one who asks made it: 409 `not_last` when not.
    pub(crate) async fn undo_last(&self, writer: &Writer, tile: &TileId) -> Answer<Arc<Written>> {
        let (name, by) = (tile.name.clone(), writer.somebody_else(tile));
        let is_theirs = move |writer: &tiles::Writer| {
            let own = by.as_ref().map_or(!writer.other, |person| writer.by.as_deref() == Some(person));
            own && matches!(writer.kind, Kind::Assistant | Kind::Routine)
        };
        let by = writer.somebody_else(tile);
        self.write_new(writer, tile, move |own, form| {
            let run = own.history(&name)?.present.filter(|present| is_theirs(&present.writer)).and_then(|present| present.run);
            let run = run.ok_or_else(|| Refusal::conflict("not_last", "the last change of this tile was not made by this assistant, or is not known to be"))?;
            undone(own, &name, &run, by.as_deref(), form, false)
        })
        .await
    }

    /// How it stands what runs of the account changed in a tile, which the account names as on its board: of each run in its
    /// order.
    pub async fn standing(&self, account: &Arc<str>, tile: &TileRef, runs: Vec<String>) -> Answer<Vec<Standing>> {
        let Some(tile) = self.changeable(account, tile).await? else { return Ok(vec![Standing::Gone; runs.len()]) };
        let by = (tile.owner != *account).then(|| Arc::clone(account));
        let look = self.0.kit.look(&tile.owner, move |own| {
            let stands = |run: &String| {
                Ok(match own.run_change(&tile.name, run, by.as_deref())? {
                    None => Standing::Gone,
                    Some(change) if change.back => Standing::Back,
                    Some(_) => Standing::Stands,
                })
            };
            runs.iter().map(stands).collect()
        });
        look.await
    }

    /// The form of the contents that a tile reads, in one view.
    pub(crate) async fn form(&self, tile: &TileId, view: View) -> Answer<Option<i64>> {
        Ok(self.board(&tile.owner, view).await?.tiles.get(&tile.name).map(|tile| tile.manifest.data_version.into()))
    }
}

/// Whether contents may have another form than the tile reads now. Those from before the hub kept their form can only be
/// older ones, so there is no doubt about them while the tile is at its first.
fn is_other(kept: Option<i64>, now: Option<i64>) -> bool {
    match (kept, now) {
        (None, now) => now != Some(1),
        (Some(kept), now) => now.is_some_and(|now| now != kept),
    }
}

fn kept(own: &Own<'_>, tile: &str, id: i64, now: Base, form: Option<i64>, other_form: bool) -> Answer<New> {
    let not_kept = || Refusal::missing("not_kept", "these earlier contents are no longer kept");
    let (earlier, text) = own.earlier(tile, id)?.ok_or_else(not_kept)?;
    if !other_form && is_other(earlier.data_version, form) {
        let message = "these contents may have another form than the tile reads now, so it may not show them correctly; send \"otherVersion\": true to put them back all the same";
        return Err(Refusal::conflict("other_version", message));
    }
    let data = Data::kept(text.ok_or_else(not_kept)?)?;
    Ok(New { data, base: now, alone: false, back: Some((earlier.stored_at, earlier.data_version)) })
}

/// `by`: whoever undoes something in a tile that is not theirs, and so only what they changed.
fn undone(own: &Own<'_>, tile: &str, run: &str, by: Option<&str>, form: Option<i64>, other_form: bool) -> Answer<New> {
    let change = own.run_change(tile, run, by)?.ok_or_else(|| Refusal::missing("not_kept", "nothing is kept of a change by this run"))?;
    let undo = change.undo.ok_or_else(|| Refusal::conflict("changed", "the tile was changed again since this run changed it"))?;
    kept(own, tile, undo.id, Base::From(undo.base), form, other_form)
}
