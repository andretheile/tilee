//! What the person changes on the page, made in the repository.
//!
//! Each change is one commit, made while nobody else in the runner changes the repository. What an agent changed in the
//! folder and did not commit is never lost by it: it is committed before, or it stays as it is, or the change is refused. The
//! page is answered when the hub has the board with the change.

mod edits;
mod look;
mod merge;
mod new_tile;
mod own_scripts;
mod playbook;
mod publish;
mod restore;
mod take;

use serde::de::DeserializeOwned;
use tilee_rules::names::TileName;
use tilee_rules::said::Sentence;
use tilee_rules::snapshot::FILE_MAX_BYTES;
use tilee_rules::taken::{File, Tile};
use tilee_workspace::refusal::{Refusal, Result};

use super::Board;
use crate::repo::{Place, Turn};
use crate::reports::Kind;
use crate::triggers::{Answer, Kinds};
pub use edits::Edits;

/// What the refusals of a change are cut to.
const REASON_MAX: usize = 300;

/// Why a change was not made: for a reason that has a sentence for the person, or for one that nobody foresaw.
enum NotMade {
    Said(Sentence),
    Failed(Refusal),
}

impl From<Sentence> for NotMade {
    fn from(sentence: Sentence) -> Self {
        Self::Said(sentence)
    }
}

impl From<Refusal> for NotMade {
    fn from(refusal: Refusal) -> Self {
        Self::Failed(refusal)
    }
}

impl NotMade {
    /// `failed` makes the sentence of a reason that has none.
    fn answer(self, failed: impl FnOnce(String) -> Sentence) -> Answer {
        Answer::no(match self {
            Self::Said(sentence) => sentence,
            Self::Failed(refusal) => failed(reason(&refusal)),
        })
    }
}

/// Why something failed, as it is shown.
fn reason(why: &impl ToString) -> String {
    tilee_rules::text::first(why.to_string().trim(), REASON_MAX).to_owned()
}

impl Board {
    /// Says what the runner does for each kind of change.
    pub fn answer(&self, kinds: &mut Kinds) {
        self.on(kinds, "board-edit", Self::change);
        self.on(kinds, "restore", Self::restore);
        self.on(kinds, "library-take", Self::take);
        self.on(kinds, "library-update-check", Self::check_update);
        self.on(kinds, "library-update", Self::update);
        self.on(kinds, "library-update-merge", Self::lay_out);
        self.on(kinds, "memory-tile", Self::add_memory);
        self.on(kinds, "script-write", Self::write_script);
        self.on(kinds, "script-read", Self::read_script);
        self.on(kinds, "playbook-set", Self::set_playbook);
        let board = self.clone();
        kinds.add_answering("publish", move |id, publish| board.clone().publish(id, publish));
        let board = self.clone();
        kinds.add_answering("library-update-page", move |id, merged| board.clone().show_merged(id, merged));
        let board = self.clone();
        kinds.add_answering("export", move |id, _: serde::de::IgnoredAny| board.clone().export(id));
    }

    fn on<T: DeserializeOwned, F: Future<Output = Answer> + Send + 'static>(&self, kinds: &mut Kinds, kind: &'static str, run: impl Fn(Self, T) -> F + Send + Sync + 'static) {
        let board = self.clone();
        kinds.add(kind, move |asked| run(board.clone(), asked));
    }

    /// To be the only one in the runner who changes the repository, with what the person arranged before in a commit of its
    /// own. Whoever has this last, before the runner ends, leaves nothing undone.
    pub async fn turn(&self) -> Turn<'_> {
        let turn = self.repository.turn().await;
        self.commit_edits(&turn, None).await;
        turn
    }

    /// The end of a change that was made in this turn, or not.
    async fn finish(&self, turn: Turn<'_>, made: Result<Answer, NotMade>, failed: impl FnOnce(String) -> Sentence) -> Answer {
        match made {
            Ok(answer) => {
                self.show(turn).await;
                answer
            }
            Err(why) => why.answer(failed),
        }
    }

    /// After a commit in this turn: the hub gets the board as it is now, before anybody is told that it is so.
    async fn show(&self, turn: Turn<'_>) {
        drop(turn);
        self.has_changed().await;
    }

    /// The same after a commit that somebody else made.
    pub async fn has_changed(&self) {
        self.committed();
        // It goes up after the draft.
        self.reports.sent(Kind::Published).await;
    }
}

/// The files of a tile that a take writes; `None` where there is no such tile.
async fn tile_at(turn: &Turn<'_>, place: Place<'_>, name: &TileName) -> Result<Option<Tile>> {
    files_in(turn, place, &format!("widgets/{name}")).await
}

/// The same of another folder that has a tile's files.
async fn files_in(turn: &Turn<'_>, place: Place<'_>, folder: &str) -> Result<Option<Tile>> {
    let found = turn.find(place, &[folder, &format!("{folder}/*")]).await?;
    if !found.iter().any(|found| found.path == folder && found.is_folder()) {
        return Ok(None);
    }
    let contents = turn.read(place, &found, FILE_MAX_BYTES as u64).await?;
    let files = contents.into_iter().filter_map(|(path, content)| {
        let path = path.strip_prefix(folder)?.strip_prefix('/')?.to_owned();
        Some(File { path, content: String::from_utf8_lossy(&content).into_owned() })
    });
    Ok(Some(Tile::of_folder(files)))
}
