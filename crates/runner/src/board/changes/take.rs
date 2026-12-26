//! Tiles that come from elsewhere: taken from the library or a gallery, and brought to a newer version later. And the tile of
//! what the assistant knows, which the runner itself writes.
//!
//! The hub sends their files with the request. A script among them runs as every tile's does, and gets no secret that the
//! person did not set for it.

use std::collections::BTreeSet;
use std::time::Duration;

use serde::{Deserialize, Deserializer};
use serde_json::{Value, json};
use tilee_rules::hash::Sha256;
use tilee_rules::json;
use tilee_rules::manifest::Kind;
use tilee_rules::names::TileName;
use tilee_rules::projects::Name;
use tilee_rules::said::Sentence;
use tilee_rules::snapshot::FILE_MAX_BYTES;
use tilee_rules::taken::{File, MANIFEST, PAGE, Tile};

use super::merge::{self, Merged, Merging};
use super::new_tile::{NewTile, write};
use super::playbook::{Instructions, path as playbook_of};
use super::{NotMade, tile_at};
use crate::board::Board;
use crate::hub::{Id, Patience};
use crate::repo::{Edit, Place, Turn};
use crate::said::say;
use crate::triggers::Answer;

/// The message of the commit with what was changed in the folder before a tile's files are replaced.
pub const SAVE: &str = "Save changes before update";

/// The page waits for what it shows.
const ANSWERING: Patience = Patience { least: Duration::from_secs(1), most: Duration::from_secs(4), tries: 3 };

/// The project of packages that a tile runs in, as the hub has it on record.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    name: Name,
    lock_sha256: Sha256,
}

#[derive(Deserialize)]
pub struct Take {
    title: String,
    /// What the folder is to be called.
    name: TileName,
    #[serde(default)]
    avoid: BTreeSet<String>,
    files: Vec<File>,
    project: Option<Project>,
    #[serde(default = "yes")]
    place: bool,
    playbook: Option<Instructions>,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
pub struct AddMemory {
    #[serde(default)]
    avoid: BTreeSet<String>,
}

/// A tile, and the version that it can get.
#[derive(Deserialize)]
pub struct Newer {
    widget: TileName,
    /// What it was taken from.
    entry: String,
    /// Those of the new version. A hub from before changes were merged sends none.
    #[serde(default)]
    files: Vec<File>,
}

/// The same as the person was shown both.
#[derive(Deserialize)]
pub struct LayOut {
    #[serde(flatten)]
    newer: Newer,
    /// The hash of the tile's own files then.
    base: Sha256,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    widget: TileName,
    entry: String,
    version: u32,
    /// The hash of the files that the person saw, which are to be replaced.
    base: Sha256,
    files: Vec<File>,
    /// The hash of the merged tile that they saw, when their own changes are to stay.
    merged: Option<Sha256>,
    project: Option<Project>,
    /// Its instructions for the assistant from now on, or none; left out, they stay as they are.
    #[serde(default, deserialize_with = "or_none")]
    playbook: Option<Option<Instructions>>,
    /// The hash of those that the person saw.
    playbook_base: Option<Sha256>,
}

/// Something that may be left out, and may be nothing.
fn or_none<'de, D: Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<Option<T>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

impl Board {
    /// Somebody else's tile, or why it is none to take. It may run in a project only if this workspace has that project at
    /// the lock that the hub names.
    fn read_tile(&self, files: Vec<File>, project: Option<Project>) -> Result<Tile, String> {
        let project = project.filter(|project| self.projects.packages_at(&project.name).as_ref() == Some(&project.lock_sha256));
        Tile::read(files, |named| project.as_ref().is_some_and(|project| *project.name == *named))
    }

    pub(super) async fn take(self, Take { title, name, avoid, files, project, place, playbook }: Take) -> Answer {
        let tile = match self.read_tile(files, project) {
            Ok(tile) => tile,
            Err(why) => return Answer::failed(why),
        };
        let has_playbook = playbook.is_some();
        let new = NewTile { name, avoid, title: &title, files: tile.files(), instructions: playbook.as_ref(), is_placed: place };
        let message = |name: &TileName| format!("Add widgets/{name}/{} from the library", if has_playbook { format!(" and {}", playbook_of(name)) } else { String::new() });
        self.add(new, message).await
    }

    /// The tile of what the assistant knows. There is one, on the board or beside it.
    pub(super) async fn add_memory(self, AddMemory { avoid }: AddMemory) -> Answer {
        match self.has_memory().await {
            Ok(true) => return Answer::no(say!("take.memory_there")),
            Ok(false) => {}
            Err(refusal) => return Answer::no(say!("take.failed", error = super::reason(&refusal))),
        }
        let title = "Memory";
        let manifest = json!({ "version": 1, "title": title, "kind": "memory", "size": { "w": 4, "h": 4 }, "de": { "title": "Gedächtnis" } });
        let files = [File { path: MANIFEST.into(), content: json::stringify_indented(&manifest) + "\n" }];
        let name = "memory".try_into().expect("this is a tile's name");
        let new = NewTile { name, avoid, title, files: &files, instructions: None, is_placed: true };
        self.add(new, |name| format!("Add widgets/{name}/, what the assistant knows")).await
    }

    /// Whether the board has the tile of what the assistant knows, or had it and still holds it.
    async fn has_memory(&self) -> tilee_workspace::refusal::Result<bool> {
        let found = self.repository.find(Place::Folder, &["widgets/*/widget.json"]).await?;
        let manifests = self.repository.read(Place::Folder, &found, FILE_MAX_BYTES as u64).await?;
        let is_memory = |manifest: &[u8]| matches!(json::parse(&String::from_utf8_lossy(manifest)), Ok(Value::Object(manifest)) if Kind::of(&manifest) == Kind::Memory);
        Ok(manifests.iter().any(|(_, manifest)| is_memory(manifest)))
    }

    /// What there is to know of a taken tile, before the person decides on a newer version of it, and of both together when
    /// they changed it.
    pub(super) async fn check_update(self, newer: Newer) -> Answer {
        let look = async {
            let turn = self.repository.turn().await;
            let now = taken_from(&turn, Place::Folder, &newer.widget, &newer.entry).await?;
            let answer = Answer::yes().with("tile", now.facts());
            let is_changed = now.from_hash().is_none_or(|hash| hash != *now.hash());
            // What is wrong with the new version is said when it is to be written.
            let Some(new) = newer.tile().ok().filter(|_| is_changed) else { return Ok(answer) };
            let merged = Merging { turn: &turn, name: &newer.widget, now: &now, new: &new }.look(Place::Folder).await?;
            Ok::<_, NotMade>(answer.with("merged", merged.told))
        };
        look.await.unwrap_or_else(|why| why.answer(Sentence::plain))
    }

    /// Shows the hub the page of the merged tile.
    pub(super) async fn show_merged(self, id: Id, newer: Newer) -> Answer {
        let look = async {
            let turn = self.repository.turn().await;
            let now = taken_from(&turn, Place::Folder, &newer.widget, &newer.entry).await?;
            let new = newer.tile()?;
            Ok::<_, NotMade>(Merging { turn: &turn, name: &newer.widget, now: &now, new: &new }.look(Place::Folder).await?)
        };
        let (merged, answer) = match look.await {
            Ok(Merged { tile, told }) => (told.tile.map(|facts| (facts.hash, tile)), Answer::yes()),
            Err(why) => (None, why.answer(Sentence::plain)),
        };
        let page = merged.and_then(|(hash, tile)| {
            let page = tile.files().iter().find(|file| file.path == PAGE)?;
            Some(json!({ "hash": hash, "page": self.secrets.values().taken_out_of(&page.content) }))
        });
        let (path, said) = (format!("/api/workspace/merged-answers/{id}"), json!({ "merged": page }));
        if let Err(failure) = ANSWERING.with(|| self.hub.post(&path, &said), |_, _| {}).await {
            self.log.warn("update.page-not-sent", &[("widget", &newer.widget), ("error", &failure)]);
        }
        answer
    }

    /// Lays a tile and its new version out for the builder, who is to make one of them.
    pub(super) async fn lay_out(self, LayOut { newer, base }: LayOut) -> Answer {
        let turn = self.turn().await;
        let name = &newer.widget;
        let made = async {
            let now = taken_from(&turn, Place::Folder, name, &newer.entry).await?;
            if now.hash() != base {
                return Err(say!("update.changed", name = &**name).into());
            }
            let new = newer.tile()?;
            let edits = Merging { turn: &turn, name, now: &now, new: &new }.lay_out(Place::Folder).await?;
            turn.commit(&edits, "library", &format!("Lay out the new version of widgets/{name}/ for the builder")).await?;
            Ok::<_, NotMade>(Answer::yes().with("widget", &**name))
        };
        let made = made.await;
        self.finish(turn, made, |error| say!("update.failed", error = error)).await
    }

    pub(super) async fn update(self, Update { widget, entry, version, base, files, merged, project, playbook, playbook_base }: Update) -> Answer {
        let tile = match self.read_tile(files, project) {
            Ok(tile) => tile,
            Err(why) => return Answer::failed(why),
        };
        let turn = self.turn().await;
        let made = async {
            turn.save(SAVE).await?;
            let head = turn.head().await?;
            let now = taken_from(&turn, Place::Commit(&head), &widget, &entry).await?;
            if now.hash() != base {
                return Err(say!("update.changed", name = &*widget).into());
            }
            let mut edits = replace(&widget, &now, tile.files());
            if let Some(playbook) = playbook {
                let path = playbook_of(&widget);
                // Something else than a file has no text, and is not what the person saw.
                let there = turn.find(Place::Commit(&head), &[&path]).await?;
                let text = turn.text(Place::Commit(&head), &path, FILE_MAX_BYTES as u64).await?;
                if there.is_empty() != playbook_base.is_none() || text.map(Sha256::of) != playbook_base {
                    return Err(say!("update.playbook_changed", name = &*widget).into());
                }
                edits.push(playbook.map_or(Edit::Remove(path), |playbook| Edit::Write(playbook.write_for(&widget))));
            }
            let message = format!("Update widgets/{widget}/ from the library to version {version}");
            let laid_out = Edit::Remove(merge::folder(&widget));
            if let Some(merged) = merged {
                let both = Merging { turn: &turn, name: &widget, now: &now, new: &tile }.look(Place::Commit(&head)).await?;
                if both.told.tile.is_none_or(|facts| facts.hash != *merged) {
                    return Err(say!("update.changed", name = &*widget).into());
                }
                // The new version is in the history as it came, for the next one to be compared with, and to go back to.
                let mut kept = replace(&widget, &tile, both.tile.files());
                kept.push(laid_out);
                turn.commit_each(&[(&edits, &message), (&kept, &format!("Keep what was changed in widgets/{widget}/ in version {version}"))], "library").await?;
            } else {
                edits.push(laid_out);
                turn.commit(&edits, "library", &message).await?;
            }
            Ok::<_, NotMade>(Answer::yes().with("widget", &*widget))
        };
        let made = made.await;
        self.finish(turn, made, |error| say!("update.failed", error = error)).await
    }
}

impl Newer {
    /// The new version. Whether the project that it names is there is for the update itself to see.
    fn tile(&self) -> Result<Tile, Sentence> {
        Tile::read(self.files.clone(), |_| true).map_err(Sentence::plain)
    }
}

/// The files of a tile that says itself that it was taken from there.
async fn taken_from(turn: &Turn<'_>, place: Place<'_>, name: &TileName, entry: &str) -> Result<Tile, NotMade> {
    let Some(tile) = tile_at(turn, place, name).await? else { return Err(say!("update.no_tile", name = &**name).into()) };
    let manifest = tile.files().iter().find(|file| file.path == MANIFEST).and_then(|file| json::parse(&file.content).ok()).unwrap_or_default();
    if manifest["from"]["entry"] == entry { Ok(tile) } else { Err(say!("update.no_source", name = &**name).into()) }
}

/// What puts these files in the place of those that a take writes. Every other file in the tile's folder stays.
pub fn replace(name: &TileName, now: &Tile, files: &[File]) -> Vec<Edit> {
    let gone = now.files().iter().filter(|old| !files.iter().any(|new| new.path == old.path));
    let gone = gone.map(|old| Edit::Remove(format!("widgets/{name}/{}", old.path)));
    gone.chain(files.iter().map(|file| Edit::Write(write(name, file)))).collect()
}
