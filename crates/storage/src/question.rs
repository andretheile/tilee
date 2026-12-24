use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::chat;
use crate::error::Result;
use crate::file::File;
use crate::records;
use crate::store::Options;
use crate::tiles;
use crate::time::Time;

/// What can be asked of one account, as JSON: `{"tiles":"usage"}`, or `{"tiles":{"get":{"tile":"todo"}}}`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Question {
    Tiles(tiles::Question),
    Chat(chat::Question),
    Records(records::Question),
    /// Writes the account's file anew without what it freed.
    Scrub,
    /// Deletes the account's file.
    Forget,
}

impl Question {
    /// Whether it can change something, and so needs the account's file.
    pub fn writes(&self) -> bool {
        match self {
            Self::Tiles(question) => question.writes(),
            Self::Chat(question) => question.writes(),
            Self::Records(question) => question.writes(),
            Self::Scrub => false,
            Self::Forget => true,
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

pub fn said(what: impl Serialize) -> Result<Answer> {
    Ok(Answer { said: serde_json::to_string(&what)?, contents: None })
}

/// What is said of something that holds contents, or null where there is none.
pub fn holding<T: Serialize>(what: Option<(T, Option<String>)>) -> Result<Answer> {
    let (what, contents) = what.unzip();
    Ok(Answer { contents: contents.flatten(), ..said(what)? })
}

/// One account at the moment of a question. Each part of what it keeps is a file here.
pub struct Account<'a> {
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
        match question {
            Question::Tiles(question) => self.answer_tiles(question, contents),
            Question::Chat(question) => self.answer_chat(question),
            Question::Records(question) => self.answer_records(&question),
            Question::Scrub => said(self.file.scrub()?),
            // There is no file any longer (shards.rs).
            Question::Forget => said(()),
        }
    }
}
