//! A person's own scripts, each a tile: they are written on the page, and are in the repository and nowhere else.

use std::collections::BTreeSet;

use serde::Deserialize;
use serde_json::Value;
use tilee_rules::hash::Sha256;
use tilee_rules::names::TileName;
use tilee_rules::own_script::{OwnScript, Shown};
use tilee_rules::said::Sentence;

use super::new_tile::NewTile;
use super::take::{SAVE, replace};
use super::{NotMade, tile_at};
use crate::board::Board;
use crate::repo::{Place, Turn};
use crate::said::say;
use crate::triggers::Answer;

#[derive(Deserialize)]
pub struct WriteScript {
    script: Value,
    #[serde(default)]
    avoid: BTreeSet<String>,
    /// The tile that has it, or none for a new one.
    widget: Option<TileName>,
    /// The hash of the files that the person saw in it.
    base: Option<Sha256>,
}

#[derive(Deserialize)]
pub struct ReadScript {
    widget: TileName,
}

impl Board {
    pub(super) async fn write_script(self, WriteScript { script, avoid, widget, base }: WriteScript) -> Answer {
        let script = match OwnScript::read(&script) {
            Ok(script) => script,
            Err(fault) => return Answer::failed(fault.to_string()),
        };
        let Some(widget) = widget else {
            let new = NewTile { name: script.tile_name(), avoid, title: script.title(), files: &script.files(&[]), instructions: None, is_placed: true };
            return self.add(new, |name| format!("Add widgets/{name}/, a script")).await;
        };
        let turn = self.turn().await;
        let made = change(&turn, &script, &widget, base).await;
        if made.is_ok() {
            self.scripts.wrote(&widget).await;
        }
        self.finish(turn, made, |error| say!("script.failed", error = error)).await
    }

    pub(super) async fn read_script(self, ReadScript { widget }: ReadScript) -> Answer {
        match shown(&self.repository.turn().await, &widget).await {
            Ok(shown) => Answer::yes().with("script", shown),
            Err(why) => why.answer(Sentence::plain),
        }
    }
}

async fn change(turn: &Turn<'_>, script: &OwnScript, widget: &TileName, base: Option<Sha256>) -> Result<Answer, NotMade> {
    turn.save(SAVE).await?;
    let Some(tile) = tile_at(turn, Place::Commit(&turn.head().await?), widget).await? else { return Err(say!("script.no_tile", name = &**widget).into()) };
    if Some(tile.hash()) != base {
        return Err(say!("script.changed").into());
    }
    if OwnScript::of(tile.files()).is_none() {
        return Err(say!("script.other_form", name = &**widget).into());
    }
    turn.commit(&replace(widget, &tile, &script.files(tile.files())), "script", &format!("Change the script widgets/{widget}/")).await?;
    Ok(Answer::yes().with("widget", &**widget))
}

/// The script of a tile as it is in the folder.
async fn shown(turn: &Turn<'_>, name: &TileName) -> Result<Shown, NotMade> {
    let Some(tile) = tile_at(turn, Place::Folder, name).await? else { return Err(say!("script.no_tile", name = &**name).into()) };
    let script = OwnScript::of(tile.files()).ok_or_else(|| say!("script.other_form", name = &**name))?;
    Ok(Shown { script, base: tile.hash() })
}
