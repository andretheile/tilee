use std::cell::Cell;
use std::ops::Deref;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tilee_clock::Time;

use crate::chat;
use crate::error::Result;
use crate::file::File;
use crate::pending::After;
use crate::records;
use crate::store::Options;
use crate::tiles;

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
    pub(crate) id: &'a str,
    pub(crate) file: &'a File,
    pub(crate) now: Time,
    pub(crate) options: &'a Options,
}

impl Account<'_> {
    /// Whose this is.
    #[must_use]
    pub fn id(&self) -> &str {
        self.id
    }

    #[must_use]
    pub fn now(&self) -> Time {
        self.now
    }

    pub(crate) fn db(&self) -> &Connection {
        self.file.db()
    }

    pub(crate) fn answer(&self, question: Question, contents: Option<String>) -> Result<Answer> {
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

/// One account while something of it is changed, all of it or nothing.
pub struct Own<'a> {
    account: Account<'a>,
    pub(crate) after: After,
    /// Whether a record was changed, any of which may be one that is to be looked at.
    pub(crate) records_changed: Cell<bool>,
}

impl<'a> Own<'a> {
    pub(crate) fn of(account: Account<'a>) -> Self {
        Self { account, after: After::default(), records_changed: Cell::new(false) }
    }

    /// Has something happen once the change is kept, such as a page that is told, and not at all when it is not. What
    /// is left for after one change happens before that of the next change of the account. It is done on the account's
    /// thread, and so has to be quick.
    pub fn after(&self, what: impl FnOnce() + Send + 'static) {
        self.after.add(what);
    }
}

impl<'a> Deref for Own<'a> {
    type Target = Account<'a>;

    fn deref(&self) -> &Account<'a> {
        &self.account
    }
}
