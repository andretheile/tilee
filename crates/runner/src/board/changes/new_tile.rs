//! A new tile: the name of its folder, its files, and its place on the board.

use std::collections::BTreeSet;

use tilee_rules::board::Document;
use tilee_rules::manifest::{Manifest, Size};
use tilee_rules::names::TileName;
use tilee_rules::problems::Problems;
use tilee_rules::snapshot::FILE_MAX_BYTES;
use tilee_rules::taken::{File, MANIFEST, Script};
use tilee_workspace::refusal::Result;

use super::NotMade;
use super::playbook::Instructions;
use crate::board::Board;
use crate::repo::{Edit, Place, Turn, Write};
use crate::said::say;
use crate::triggers::Answer;

const BOARD: &str = "board.json";

pub struct NewTile<'a> {
    pub name: TileName,
    /// Names that it may not get: the hub has contents of an earlier tile under them.
    pub avoid: BTreeSet<String>,
    pub title: &'a str,
    pub files: &'a [File],
    pub instructions: Option<&'a Instructions>,
    /// Whether it goes on the board. Otherwise it waits beside it.
    pub is_placed: bool,
}

impl Board {
    /// Puts a new tile into the repository, under its name or the next one that is free. `message` is that of the commit, for
    /// the name that it got: it never has the title, which may be somebody else's words and which the agents read in the
    /// history.
    pub(super) async fn add(&self, new: NewTile<'_>, message: impl FnOnce(&TileName) -> String) -> Answer {
        let turn = self.turn().await;
        let made = add(&turn, new, message).await;
        self.finish(turn, made, |error| say!("take.failed", error = error)).await
    }
}

async fn add(turn: &Turn<'_>, new: NewTile<'_>, message: impl FnOnce(&TileName) -> String) -> Result<Answer, NotMade> {
    let NewTile { name, avoid, title, files, instructions, is_placed } = new;
    let Some(name) = free_name(turn, &name, &avoid).await? else { return Err(say!("take.no_name", name = &*name).into()) };
    let edits = files.iter().map(|file| write(&name, file)).chain(instructions.map(|text| text.write_for(&name))).map(Edit::Write).collect();
    let message = message(&name);
    let has_place = if is_placed {
        let manifest = files.iter().find(|file| file.path == MANIFEST).map(|file| &*file.content);
        commit_with_place(turn, edits, &name, size_in(manifest), "library", &message).await?.1
    } else {
        turn.commit(&edits, "library", &message).await?;
        true
    };
    let answer = if has_place { Answer::yes() } else { Answer::yes_with(say!("take.unplaced", title = title)) };
    Ok(answer.with("widget", &*name))
}

/// A file of a tile, as it is written: its scripts are programs.
pub fn write(tile: &TileName, File { path, content }: &File) -> Write {
    let write = Write::shared(format!("widgets/{tile}/{path}"), content.as_str());
    if Script::named(path).is_some() { write.executable() } else { write }
}

/// The name for a new tile: the one that is wanted, or with a number after it. Nothing is under it yet, neither in the
/// latest commit nor in the folder, and there are no instructions for the assistant either that a tile of that name would
/// find.
pub async fn free_name(turn: &Turn<'_>, wanted: &TileName, avoid: &BTreeSet<String>) -> Result<Option<TileName>> {
    const TAKEN: [&str; 2] = ["widgets/*", "playbooks/*"];
    let mut found = turn.find(Place::Folder, &TAKEN).await?;
    found.extend(turn.find(Place::Commit(&turn.head().await?), &TAKEN).await?);
    let taken: BTreeSet<_> = found.iter().map(|found| found.name().trim_end_matches(".md")).collect();
    Ok(wanted.choices().find(|name| !taken.contains(&**name) && !avoid.contains(&**name)))
}

/// The size that a tile asks for in its `widget.json`.
pub fn size_in(manifest: Option<&str>) -> Size {
    manifest.and_then(|text| Manifest::read(text, MANIFEST, &mut Problems::default())).map(|manifest| manifest.size).unwrap_or_default()
}

/// Commits a change that brings a tile, and puts the tile on the board where there is room. That is in the same commit
/// unless somebody has changed the board in the folder: then it is done there, for the next commit.
///
/// Returns the commit, or `None` when everything was so already, and whether the tile has a place.
pub async fn commit_with_place(turn: &Turn<'_>, mut edits: Vec<Edit>, tile: &TileName, size: Size, what: &str, message: &str) -> Result<(Option<String>, bool)> {
    let with_tile = |text: &str| {
        let mut board = Document::read(Some(text)).ok()?;
        board.add(tile, size).then(|| board.into_text())
    };
    let head = turn.head().await?;
    let committed = turn.text(Place::Commit(&head), BOARD, FILE_MAX_BYTES as u64).await?;
    let in_folder = async || turn.text(Place::Folder, BOARD, FILE_MAX_BYTES as u64).await;
    let is_committed = committed.is_some() && in_folder().await? == committed;
    let mut has_place = false;
    if let Some(board) = committed.filter(|_| is_committed).and_then(|text| with_tile(&text)) {
        has_place = true;
        edits.extend(board.map(|board| Edit::Write(Write::shared(BOARD, board))));
    }
    let commit = turn.commit(&edits, what, message).await?;
    if !is_committed && let Some(board) = in_folder().await?.and_then(|text| with_tile(&text)) {
        has_place = true;
        if let Some(board) = board {
            turn.write(BOARD, &board).await?;
        }
    }
    Ok((commit, has_place))
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use tilee_rules::said::Sentence;

    use super::*;
    use crate::repo::tests::Workspace;

    /// Adds a tile that wants to be `clock`.
    async fn add_clock(workspace: &Workspace, avoid: &[&str]) -> Value {
        let files = [("widget.json", r#"{"title":"Clock","size":{"w":5,"h":2}}"#), ("index.html", "<p>"), ("refresh.sh", "date")];
        let files = files.map(|(path, content)| File { path: path.into(), content: content.into() });
        let avoid = avoid.iter().map(|&name| name.to_owned()).collect();
        let new = NewTile { name: "clock".try_into().unwrap(), avoid, title: "Clock", files: &files, instructions: None, is_placed: true };
        let made = add(&workspace.repository.turn().await, new, |name| format!("Add {name}")).await;
        json!(made.unwrap_or_else(|why| why.answer(Sentence::plain)))
    }

    #[tokio::test]
    async fn a_new_tile_gets_a_name_that_nothing_has() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/clock/index.html", "somebody's");
        workspace.write("widgets/clock-2/index.html", "");
        workspace.commit("Two");
        // One is in the folder alone, one in the latest commit alone, and one would find instructions that it did not bring.
        workspace.git(&["rm", "--quiet", "-r", "--cached", "widgets/clock"]);
        workspace.git(&["commit", "--quiet", "-m", "One"]);
        std::fs::remove_dir_all(workspace.path("widgets/clock-2")).unwrap();
        workspace.write("playbooks/clock-3.md", "");
        assert_eq!(add_clock(&workspace, &["clock-4"]).await, json!({ "ok": true, "message": "", "widget": "clock-5" }));
        assert_eq!(workspace.commits()[0], "Add clock-5");
        assert_eq!(workspace.git(&["ls-files", "--stage", "widgets/clock-5/refresh.sh"]).split(' ').next(), Some("100755"));
        assert_eq!(workspace.read("widgets/clock/index.html"), "somebody's");
        let taken: Vec<_> = TileName::try_from("clock").unwrap().choices().map(|name| name.to_string()).collect();
        let taken: Vec<_> = taken.iter().map(String::as_str).collect();
        assert_eq!(add_clock(&workspace, &taken).await["messageSaid"], json!({ "code": "take.no_name", "values": { "name": "clock" } }));
    }

    #[tokio::test]
    async fn a_new_tile_gets_its_place_where_somebody_changes_the_board_too() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        let on_board = |text: &str| serde_json::from_str::<Value>(text).unwrap()["pinned"].as_array().unwrap().iter().map(|tile| tile["widget"].clone()).collect::<Vec<_>>();
        let committed = || on_board(&workspace.git(&["show", "HEAD:board.json"]));
        let before = committed().len();
        add_clock(&workspace, &[]).await;
        assert_eq!((committed().last(), workspace.git(&["status", "--porcelain"]).as_str()), (Some(&json!("clock")), ""));
        assert_eq!(committed().len(), before + 1);

        workspace.write("board.json", r#"{"title":"Theirs","pinned":[]}"#);
        assert_eq!(add_clock(&workspace, &[]).await, json!({ "ok": true, "message": "", "widget": "clock-2" }));
        assert_eq!((committed().last(), on_board(&workspace.read("board.json"))), (Some(&json!("clock")), vec![json!("clock-2")]));
        assert!(workspace.read("board.json").contains("Theirs"));

        workspace.write("board.json", "{ not yet");
        let unplaced = json!({ "code": "take.unplaced", "values": { "title": "Clock" } });
        assert_eq!(add_clock(&workspace, &[]).await["messageSaid"], unplaced);
        assert_eq!((workspace.commits()[0].as_str(), workspace.read("board.json").as_str()), ("Add clock-3", "{ not yet"));
        std::fs::remove_file(workspace.path("board.json")).unwrap();
        workspace.commit("No board");
        assert_eq!(add_clock(&workspace, &[]).await["messageSaid"], unplaced);
    }
}
