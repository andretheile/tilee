use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::Options;
use super::answers::{NewAnswer, Query};
use super::contents::NewContents;
use super::file::File;
use super::proposed::{NewProposal, ProposalAnswer};
use super::shown::Copy;
use super::whole::Data;
use crate::error::Result;
use crate::time::Time;

/// What can be asked of one account, as JSON: `"usage"`, or `{"get":{"tile":"todo"}}`. A question's
/// contents of a tile, and an answer's, are a text beside it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(super) enum Question {
    /// What the tiles' contents take together, in bytes.
    Usage,
    /// What a tile holds.
    Get {
        tile: String,
    },
    /// The tiles there are contents of, also those left behind.
    TilesWithData,
    /// Writes a tile's contents, when the version it is based on is still there.
    Write(NewContents),
    /// Who wrote what a tile holds, and what it held before.
    History {
        tile: String,
    },
    /// Earlier contents, to be put back.
    Earlier {
        tile: String,
        id: i64,
    },
    /// What others than the reader changed in a tile since a moment.
    ChangesSince {
        tile: String,
        since: Time,
        reader: String,
    },
    /// How a run's change of a tile stands; with `by`, only of a run recorded as that person's.
    RunChange {
        tile: String,
        run: String,
        by: Option<String>,
    },
    /// Deletes a tile's earlier contents.
    DropEarlier {
        tile: String,
    },
    /// Keeps contents proposed for a tile until the person answers.
    Propose(NewProposal),
    /// Every proposal that is kept.
    Proposed,
    /// One of them, with its contents while it waits.
    Proposal {
        id: i64,
    },
    AnswerProposal {
        id: i64,
        answer: ProposalAnswer,
    },
    /// The copies of the notes the account shows to others.
    Shown,
    /// Keeps these copies, and of all only those that `wanted` names (`<entry> <sha>`).
    SetShown {
        copies: Vec<Copy>,
        wanted: Vec<String>,
    },
    /// Persons whose yes to a tile ended are no longer named as its writers.
    ForgetWriters {
        tile: String,
        persons: Vec<String>,
    },
    /// The tiles that are there; what the others held is deleted a while after they left.
    KeepOnly {
        tiles: Vec<String>,
    },
    /// Keeps the last answer of a query.
    KeepAnswer(NewAnswer),
    LastAnswer {
        tile: String,
        query: String,
        key: String,
        sql_hash: String,
    },
    /// The queries that are there: the answers of every other one go.
    KeepAnswersOnly {
        queries: Vec<Query>,
    },
    /// The texts of the account's Today.
    Today,
    /// Puts `is` in place of `was`, when that still stands there.
    SwapToday {
        kind: String,
        tile: String,
        was: Option<String>,
        is: Option<String>,
    },
    /// The `setup` in the contents of each of these tiles.
    SetupMarks {
        tiles: Vec<String>,
    },
    HasData,
    Export,
    /// Replaces everything by an archive's, but what was written since `keep_since`.
    Import {
        data: Data,
        keep_since: Option<Time>,
    },
    /// Writes the account's file anew without what it freed.
    Scrub,
    /// Deletes the account's file.
    Forget,
}

impl Question {
    /// Whether it can change something, and so needs the account's file.
    pub fn writes(&self) -> bool {
        use Question::*;
        match self {
            Usage | Get { .. } | TilesWithData | History { .. } | Earlier { .. } | ChangesSince { .. } | RunChange { .. } => false,
            Proposed | Proposal { .. } | Shown | LastAnswer { .. } | Today | SetupMarks { .. } | HasData | Export | Scrub => false,
            Write(_) | DropEarlier { .. } | Propose(_) | AnswerProposal { .. } | SetShown { .. } | ForgetWriters { .. } => true,
            KeepOnly { .. } | KeepAnswer(_) | KeepAnswersOnly { .. } | SwapToday { .. } | Import { .. } | Forget => true,
        }
    }
}

/// An answer: `said` is JSON, and `contents` the contents of a tile, or the answer of a query, that it
/// is about.
#[derive(Debug, PartialEq)]
pub struct Answer {
    pub said: String,
    pub contents: Option<String>,
}

pub(super) fn said(what: impl Serialize) -> Result<Answer> {
    Ok(Answer { said: serde_json::to_string(&what)?, contents: None })
}

/// What is said of something that holds contents, or null where there is none.
pub(super) fn holding<T: Serialize>(what: Option<(T, Option<String>)>) -> Result<Answer> {
    let (what, contents) = what.unzip();
    Ok(Answer { contents: contents.flatten(), ..said(what)? })
}

/// One account at the moment of a question. Each part of what it keeps is a file here.
pub(super) struct Account<'a> {
    pub id: &'a str,
    pub file: &'a File,
    pub now: Time,
    pub options: &'a Options,
}

impl Account<'_> {
    pub fn db(&self) -> &Connection {
        self.file.db()
    }

    pub fn answer(&self, question: Question, contents: Option<String>) -> Result<Answer> {
        let contents = contents.unwrap_or_default();
        match question {
            Question::Usage => said(self.file.used()?),
            Question::Get { tile } => holding(self.contents(&tile)?),
            Question::TilesWithData => said(self.tiles_with_data()?),
            Question::Write(new) => self.write(&new, &contents),
            Question::History { tile } => said(self.history(&tile)?),
            Question::Earlier { tile, id } => holding(self.earlier(&tile, id)?),
            Question::ChangesSince { tile, since, reader } => said(self.changes_since(&tile, since, &reader)?),
            Question::RunChange { tile, run, by } => said(self.run_change(&tile, &run, by.as_deref())?),
            Question::DropEarlier { tile } => said(self.drop_earlier(&tile)?),
            Question::Propose(new) => said(self.propose(&new, &contents)?),
            Question::Proposed => said(self.proposed()?),
            Question::Proposal { id } => holding(self.proposal(id)?),
            Question::AnswerProposal { id, answer } => said(self.answer_proposal(id, &answer)?),
            Question::Shown => said(self.shown()?),
            Question::SetShown { copies, wanted } => said(self.set_shown(&copies, &wanted)?),
            Question::ForgetWriters { tile, persons } => said(self.forget_writers(&tile, &persons)?),
            Question::KeepOnly { tiles } => said(self.keep_only(&tiles)?),
            Question::KeepAnswer(new) => said(self.keep_answer(&new, &contents)?),
            Question::LastAnswer { tile, query, key, sql_hash } => holding(self.last_answer(&tile, &query, &key, &sql_hash)?),
            Question::KeepAnswersOnly { queries } => said(self.keep_answers_only(&queries)?),
            Question::Today => said(self.today()?),
            Question::SwapToday { kind, tile, was, is } => said(self.swap_today(&kind, &tile, was.as_deref(), is.as_deref())?),
            Question::SetupMarks { tiles } => said(self.setup_marks(&tiles)?),
            Question::HasData => said(self.has_data()?),
            Question::Export => said(self.export()?),
            Question::Import { data, keep_since } => said(self.import(&data, keep_since)?),
            Question::Scrub => said(self.file.scrub()?),
            // There is no file any longer (shards.rs).
            Question::Forget => said(()),
        }
    }
}
