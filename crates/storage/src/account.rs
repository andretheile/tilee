use std::cell::Cell;
use std::ops::Deref;

use rusqlite::Connection;
use tilee_clock::Time;

use crate::file::File;
use crate::pending::After;
use crate::store::Options;

/// One account at the moment it is looked at. Each part of what it keeps is a file here.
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
