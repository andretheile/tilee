//! Going back to an earlier version, of the whole board or of one tile.
//!
//! Nothing of the history is lost by it. What is changed in the folder is committed first, and what was is a new commit on
//! top. The contents of the tiles are not in the repository, and stay as they are.

use serde::Deserialize;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::snapshot::FILE_MAX_BYTES;

use super::NotMade;
use super::new_tile::{commit_with_place, size_in};
use crate::board::Board;
use crate::repo::{Commit, Edit, Past, Place, Turn};
use crate::said::say;
use crate::triggers::Answer;

const SAVE: &str = "Save changes before restore";
const WHAT: &str = "restore";

#[derive(Deserialize)]
pub struct Restore {
    sha: String,
    /// Only this tile.
    widget: Option<TileName>,
}

impl Board {
    pub(super) async fn restore(self, Restore { sha, widget }: Restore) -> Answer {
        let turn = self.turn().await;
        let made = match widget {
            None => whole(&turn, &sha).await,
            Some(tile) => one(&turn, &sha, &tile).await,
        };
        self.finish(turn, made.map(Answer::yes_with), Sentence::plain).await
    }
}

/// The commit that was asked for.
async fn named(turn: &Turn<'_>, sha: &str) -> Result<String, NotMade> {
    turn.commit_named(sha).await?.ok_or_else(|| say!("restore.no_commit", sha = tilee_rules::text::first(sha, 64)).into())
}

fn short(sha: &str) -> &str {
    sha.get(..7).unwrap_or(sha)
}

/// `2026-11-25 14:03 UTC`: the page reads this in the message, and shows it in the person's own zone.
fn when(commit: &Commit) -> String {
    let at = commit.at.to_string();
    let part = |from, to| at.get(from..to).unwrap_or_default();
    format!("{} {} UTC", part(0, 10), part(11, 16))
}

async fn whole(turn: &Turn<'_>, sha: &str) -> Result<Sentence, NotMade> {
    let commit = named(turn, sha).await?;
    let (Some(was), Some(tree)) = (turn.commits(&commit, 1).await?.pop(), turn.folder_in(&commit, "").await?) else {
        return Err(say!("restore.no_commit", sha = commit).into());
    };
    turn.save(SAVE).await?;
    let message = format!("Restore the board from {} ({})", when(&was), short(&commit));
    let made = turn.commit(&[Edit::Folder { path: String::new(), tree }], WHAT, &message).await?;
    Ok(if made.is_some() { Sentence::plain(message) } else { say!("restore.matches", sha = short(&commit)) })
}

/// A version of a tile to go back to.
struct Version {
    commit: Commit,
    /// What the tile's folder was called then.
    folder: String,
    title: Option<String>,
}

/// The version of the commit that was asked for, which has to be one that changed the tile. One that removed it stands for
/// the last one that had it.
fn version(past: &Past, tile: &TileName, commit: &str) -> Result<Version, Sentence> {
    let mut versions = past.versions(tile).skip_while(|version| version.commit.sha != commit).peekable();
    if versions.peek().is_none() {
        return Err(say!("restore.widget.not_changed", sha = short(commit), name = &**tile));
    }
    let version = versions.find(|version| !version.is_gone).ok_or_else(|| say!("restore.widget.no_version", name = &**tile, sha = short(commit)))?;
    Ok(Version { commit: version.commit.clone(), folder: format!("widgets/{}", version.name), title: version.told.title.clone() })
}

async fn one(turn: &Turn<'_>, sha: &str, tile: &TileName) -> Result<Sentence, NotMade> {
    let asked = named(turn, sha).await?;
    let Version { commit, folder, title: was_called } = version(&*turn.past(&turn.head().await?).await?, tile, &asked)?;
    let sha = short(&commit.sha);
    let Some(tree) = turn.folder_in(&commit.sha, &folder).await? else {
        return Err(say!("restore.widget.not_a_folder", path = folder.trim_start_matches("widgets/"), sha = sha).into());
    };

    turn.save(SAVE).await?;
    let head = turn.head().await?;
    let path = format!("widgets/{tile}");
    let is_there = turn.folder_in(&head, &path).await?.is_some();
    let is_called = turn.past(&head).await?.versions(tile).next().filter(|latest| !latest.is_gone).and_then(|latest| latest.told.title.clone());
    let title = is_called.or(was_called).unwrap_or_else(|| tile.to_string());
    let message = format!("Restore {title} from {} ({sha})", when(&commit));
    let edit = Edit::Folder { path, tree };
    let (made, has_place) = if is_there {
        (turn.commit(&[edit], WHAT, &message).await?, true)
    } else {
        let manifest = turn.text(Place::Commit(&commit.sha), &format!("{folder}/widget.json"), FILE_MAX_BYTES as u64).await?;
        commit_with_place(turn, vec![edit], tile, size_in(manifest.as_deref()), WHAT, &message).await?
    };
    Ok(match (made, has_place) {
        (None, _) => say!("restore.widget.matches", title = title, sha = sha),
        (Some(_), true) => Sentence::plain(message),
        (Some(_), false) => say!("restore.widget.unplaced", title = title, when = when(&commit), sha = sha),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;
    use crate::repo::tests::Workspace;

    #[tokio::test]
    async fn a_version_that_there_is_none_of_changes_nothing() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/clock/widget.json", r#"{"title":"Clock"}"#);
        workspace.commit("Clock");
        workspace.write("notes.md", "not committed");
        let before = workspace.commits();
        let sha = workspace.git(&["rev-parse", "HEAD"]).trim().to_owned();
        let first = workspace.git(&["rev-parse", "HEAD~"]).trim().to_owned();
        let turn = workspace.repository.turn().await;
        let said = |made: Result<Sentence, NotMade>| json!(made.map_or_else(|why| why.answer(Sentence::plain), Answer::yes_with));
        let back = async |sha: &str, tile: &str| said(one(&turn, sha, &tile.try_into().unwrap()).await);
        assert_eq!(said(whole(&turn, "nothing").await)["message"], "commit nothing does not exist in the workspace repository");
        assert_eq!(back("--all", "clock").await["messageSaid"]["code"], "restore.no_commit");
        assert_eq!(back(&first, "clock").await["message"], format!("commit {} did not change widgets/clock/", &first[..7]));
        assert_eq!(back(&sha, "weather").await["messageSaid"]["code"], "restore.widget.not_changed");
        assert_eq!(workspace.commits(), before);
        assert_eq!(
            back(&sha[..12], "clock").await,
            json!({ "ok": true, "message": format!("Clock already matches {}; nothing to restore.", &sha[..7]), "messageSaid": { "code": "restore.widget.matches", "values": { "title": "Clock", "sha": &sha[..7] } } })
        );
    }

    #[tokio::test]
    async fn a_tile_that_was_removed_comes_back_from_before() {
        let workspace = Workspace::new();
        workspace.prepare(None).await;
        workspace.write("widgets/clock/widget.json", r#"{"title":"Clock","size":{"w":6,"h":2}}"#);
        workspace.write("widgets/clock/lib/time.js", "now()");
        workspace.commit("Clock");
        workspace.git(&["rm", "--quiet", "-r", "widgets/clock"]);
        workspace.commit("No clock");
        let sha = workspace.git(&["rev-parse", "HEAD"]).trim().to_owned();
        let turn = workspace.repository.turn().await;
        let done = one(&turn, &sha, &"clock".try_into().unwrap()).await.ok().unwrap();
        let restored = workspace.commits().remove(0);
        assert!(restored.starts_with("Restore Clock from 20") && restored.contains(" UTC ("), "{restored}");
        assert_eq!((done.text, workspace.read("widgets/clock/lib/time.js").as_str()), (restored, "now()"));
        let board: Value = serde_json::from_str(&workspace.read("board.json")).unwrap();
        let place = board["pinned"].as_array().unwrap().last().unwrap();
        assert_eq!([&place["widget"], &place["w"], &place["h"]], [&json!("clock"), &json!(6), &json!(2)]);
    }
}
