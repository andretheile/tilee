//! Where the tiles are on the board and on the public page, and the board's look.
//!
//! An edit is in the folder and at the hub at once, and in a commit when the person is through: edits that follow one
//! another closely are one commit. Until then whoever commits everything commits them too.
//!
//! The builder may have changed the board a moment before. A tile that it put there and that the page cannot have shown yet
//! stays, though the page's arrangement does not have it.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::convert::Infallible;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use tilee_rules::board::{self, Document, Entry, Merged, NoBoard, layout_from_page, order_from_page};
use tilee_rules::json;
use tilee_rules::problems::Problems;
use tilee_rules::said::Sentence;
use tokio::sync::Notify;
use tokio::time::Instant;

use super::NotMade;
use super::look::Look;
use crate::board::Board;
use crate::repo::{NO_FILE, Place, Turn};
use crate::reports::Kind;
use crate::said::say;
use crate::triggers::Answer;

/// So long after an edit without another one, the person is through.
const THROUGH: Duration = Duration::from_secs(60);
/// The commit waits no longer than this after the first edit in it.
const LATEST: Duration = Duration::from_secs(10 * 60);
/// So long after a tile went up, the page has shown it.
const SHOWN_AFTER: Duration = Duration::from_secs(3);

/// What the page asks for with a `board-edit`.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    /// The file of a look, which is a commit of its own.
    Look(Look),
    #[serde(untagged)]
    Edit(Edit),
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edit {
    Layout(Value),
    /// The order of the public page, or nothing to take its own one away.
    Page(Value),
    Theme(Map<String, Value>),
}

/// What an edit is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Part {
    Board,
    Page,
    Look,
}

impl Edit {
    fn part(&self) -> Part {
        match self {
            Self::Layout(_) => Part::Board,
            Self::Page(_) => Part::Page,
            Self::Theme(_) => Part::Look,
        }
    }
}

impl Part {
    fn file(self) -> &'static str {
        if self == Self::Look { "theme.json" } else { "board.json" }
    }
}

/// The message of the commit that has edits of these.
fn message(parts: &BTreeSet<Part>) -> &'static str {
    match (parts.contains(&Part::Board), parts.contains(&Part::Page)) {
        (true, true) => "Rearrange the board and the page",
        (true, false) => "Rearrange the board",
        (false, true) => "Rearrange the page",
        (false, false) => "Change the look of the board",
    }
}

/// The edits that are in no commit yet, and what the page has shown of the board.
#[derive(Default)]
pub struct Edits {
    state: Mutex<State>,
    added: Notify,
}

#[derive(Default)]
struct State {
    /// By their files, each of which gets a commit of its own.
    waiting: BTreeMap<&'static str, Waiting>,
    shown: Shown,
}

struct Waiting {
    parts: BTreeSet<Part>,
    first: Instant,
    last: Instant,
}

impl Waiting {
    fn due(&self) -> Instant {
        (self.last + THROUGH).min(self.first + LATEST)
    }
}

/// Since when the page may show each tile that is on the board: for sure without a time.
#[derive(Default)]
struct Shown(Option<HashMap<String, Option<Instant>>>);

impl Shown {
    /// These are on the board that the hub has now.
    fn are(&mut self, tiles: impl Iterator<Item = String>) {
        // What is on the first one was there before the runner started, and was shown then.
        let (since, before) = match self.0.take() {
            Some(before) => (Some(Instant::now()), before),
            None => (None, HashMap::new()),
        };
        self.0 = Some(tiles.map(|tile| (before.get(&tile).copied().unwrap_or(since), tile)).map(|(since, tile)| (tile, since)).collect());
    }

    fn may_be_unseen(&self, tile: &str) -> bool {
        self.0.as_ref().is_some_and(|tiles| match tiles.get(tile) {
            Some(since) => since.is_some_and(|since| since.elapsed() < SHOWN_AFTER),
            None => true,
        })
    }
}

impl Edits {
    /// The hub has a draft with this `board.json`.
    pub fn draft_went_up(&self, board: Option<&str>) {
        let board = board.map(|text| board::Board::read(text, |_| true, &mut Problems::default()));
        self.state().shown.are(board.iter().flat_map(board::Board::tiles).map(|tile| tile.name.to_string()));
    }

    /// An edit of this part is in the folder.
    fn add(&self, part: Part) {
        let now = Instant::now();
        let mut state = self.state();
        let waiting = state.waiting.entry(part.file()).or_insert_with(|| Waiting { parts: BTreeSet::new(), first: now, last: now });
        waiting.parts.insert(part);
        waiting.last = now;
        self.added.notify_one();
    }

    /// The files whose commit is due by then, or all of them, each with its commit's message. They wait no more.
    fn take(&self, by: Option<Instant>) -> Vec<(&'static str, &'static str)> {
        let mut taken = Vec::new();
        self.state().waiting.retain(|file, waiting| {
            let is_due = by.is_none_or(|by| waiting.due() <= by);
            if is_due {
                taken.push((*file, message(&waiting.parts)));
            }
            !is_due
        });
        taken
    }

    /// Waits until a commit is due.
    async fn due(&self) {
        loop {
            let due = self.state().waiting.values().map(Waiting::due).min();
            let is_due = async {
                match due {
                    Some(due) => tokio::time::sleep_until(due).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = is_due => return,
                () = self.added.notified() => {}
            }
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Board {
    pub(super) async fn change(self, change: Change) -> Answer {
        match change {
            Change::Look(look) => self.put_look(look).await,
            Change::Edit(edit) => self.edit(edit).await,
        }
    }

    async fn edit(self, edit: Edit) -> Answer {
        let part = edit.part();
        let turn = self.repository.turn().await;
        let made = self.put(&turn, edit).await;
        let builds = turn.is_being_built();
        drop(turn);
        match made {
            Ok((is_changed, notes)) => {
                if is_changed {
                    self.edits.add(part);
                    self.reports.sent(Kind::Draft).await;
                }
                let builder = (is_changed && builds).then(|| say!("edit.builder_commits"));
                Answer::yes_with(Sentence::joined([notes].into_iter().chain(builder)))
            }
            Err(why) => why.answer(Sentence::plain),
        }
    }

    /// Puts an edit into its file, which keeps everything else. Says whether that changed it, and what the person may want
    /// to know.
    async fn put(&self, turn: &Turn<'_>, edit: Edit) -> Result<(bool, Sentence), NotMade> {
        let file = edit.part().file();
        let text = text_to_change(turn, file).await?;
        let mut merged = Merged::default();
        let mut placed = Vec::new();
        let next = match edit {
            Edit::Theme(theme) => json::file_text(&Value::Object(theme), text.as_deref()),
            Edit::Layout(layout) => {
                let layout = layout_from_page(&layout, |_| true).map_err(Sentence::plain)?;
                placed = layout.iter().flat_map(Entry::tiles).map(|tile| tile.name.to_string()).collect();
                let (mut board, tiles) = (document(text.as_deref())?, tiles(turn).await?);
                merged = board.put_layout(layout, |tile| tiles.contains(tile), |tile| self.edits.state().shown.may_be_unseen(tile));
                board.into_text()
            }
            Edit::Page(order) => {
                let order = order_from_page(&json!({ "page": order }), |_| true).map_err(Sentence::plain)?;
                let (mut board, tiles) = (document(text.as_deref())?, tiles(turn).await?);
                merged.dropped = board.put_page(order, |tile| tiles.contains(tile));
                board.into_text()
            }
        };
        if let Some(next) = &next {
            turn.write(file, next).await?;
        }
        // The page has all of these: the person just arranged them.
        if let Some(shown) = &mut self.edits.state().shown.0 {
            shown.extend(placed.into_iter().map(|tile| (tile, None)));
        }
        let kept = (!merged.kept.is_empty()).then(|| say!("edit.kept", widgets = quoted(&merged.kept)));
        let left_out = (!merged.dropped.is_empty()).then(|| say!("edit.left_out", widgets = quoted(&merged.dropped)));
        Ok((next.is_some(), Sentence::joined(kept.into_iter().chain(left_out))))
    }

    /// Commits the edits that are due by then, or all that wait. One that cannot be committed stays in the folder, where the
    /// next commit of everything takes it. While an agent works in the folder, nobody knows whose what is in the file is:
    /// they wait.
    pub(super) async fn commit_edits(&self, turn: &Turn<'_>, by: Option<Instant>) {
        if turn.has_run() {
            return;
        }
        for (file, message) in self.edits.take(by) {
            match turn.commit_file(file, message).await {
                Ok(Some(_)) => self.committed(),
                Ok(None) => {}
                Err(refusal) => self.log.warn("edit.commit-failed", &[("file", &file), ("error", &refusal)]),
            }
        }
    }

    /// Commits each edit when the person is through with it, for as long as this is held.
    pub async fn keep_edits(self) -> Infallible {
        loop {
            self.edits.due().await;
            self.repository.is_quiet().await;
            let turn = self.repository.turn().await;
            self.commit_edits(&turn, Some(Instant::now())).await;
        }
    }
}

/// The text of a file that is changed next, or what the person is told when there is no telling what it says.
pub(super) async fn text_to_change(turn: &Turn<'_>, file: &str) -> Result<Option<String>, Sentence> {
    let text = turn.text_to_change(file).await;
    text.map_err(|refusal| if refusal.is(NO_FILE) { say!("edit.not_a_file", file = file) } else { say!("edit.cannot_read", file = file, error = super::reason(&refusal)) })
}

fn document(text: Option<&str>) -> Result<Document, Sentence> {
    Document::read(text).map_err(|error| match error {
        NoBoard::NotJson(error) => say!("edit.board_invalid_json", error = error),
        NoBoard::NotObject => say!("edit.board_not_object"),
    })
}

/// The names of the tiles that are in the folder.
async fn tiles(turn: &Turn<'_>) -> Result<BTreeSet<String>, NotMade> {
    let found = turn.find(Place::Folder, &["widgets/*"]).await?;
    Ok(found.iter().filter(|found| found.is_folder()).map(|found| found.name().to_owned()).collect())
}

fn quoted(names: &[String]) -> String {
    names.iter().map(|name| format!("\"{name}\"")).collect::<Vec<_>>().join(", ")
}

#[cfg(test)]
mod tests {
    use tokio::time::advance;

    use super::*;

    #[tokio::test(start_paused = true)]
    async fn edits_that_follow_one_another_are_one_commit() {
        let edits = Edits::default();
        let take = || edits.take(Some(Instant::now()));
        edits.add(Part::Board);
        advance(THROUGH / 2).await;
        edits.add(Part::Page);
        edits.add(Part::Look);
        advance(THROUGH / 2).await;
        assert_eq!(take(), []);
        edits.due().await;
        assert_eq!(take(), [("board.json", "Rearrange the board and the page"), ("theme.json", "Change the look of the board")]);

        // Somebody who never stops.
        let begun = Instant::now();
        edits.add(Part::Page);
        while take().is_empty() {
            advance(THROUGH / 4).await;
            edits.add(Part::Page);
        }
        assert_eq!(begun.elapsed(), LATEST);
        edits.add(Part::Board);
        assert_eq!(edits.take(None), [("board.json", "Rearrange the board")]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_tile_is_unseen_until_the_page_has_shown_it() {
        let edits = Edits::default();
        let unseen = |tile: &str| edits.state().shown.may_be_unseen(tile);
        let has = |tiles: &[&str]| {
            let pinned: Vec<_> = tiles.iter().zip(0..).map(|(tile, y)| json!({ "widget": tile, "x": 0, "y": y, "w": 4, "h": 1 })).collect();
            edits.draft_went_up(Some(&json!({ "version": 1, "title": "Home", "pinned": pinned }).to_string()));
        };
        assert!(!unseen("old"), "nothing is known yet");
        has(&["old"]);
        assert_eq!([unseen("old"), unseen("new")], [false, true]);
        has(&["old", "new"]);
        advance(SHOWN_AFTER / 2).await;
        has(&["old", "new", "newer"]);
        advance(SHOWN_AFTER / 2).await;
        assert_eq!([unseen("old"), unseen("new"), unseen("newer")], [false, false, true]);
        edits.draft_went_up(None);
        assert!(unseen("old"));
    }
}
