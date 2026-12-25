//! What administrators took down, and that it stays down.
//!
//! That something is down stands in the database, with the thing itself. It is noted beside the database as well, because
//! one that is brought back from a backup does not know what was taken down after the backup was made. So the hub takes
//! all of that down again when it starts. It never lifts anything by itself.

mod marks;
mod record;
#[cfg(test)]
mod tests;

use std::fmt;
use std::sync::Arc;

use axum::http::StatusCode;
use tilee_kit::{Answer, Deleted, Kit, Refusal};

use crate::Starters;
use crate::ids::{GalleryId, Id};
use marks::{Marked, Marks};
use record::{Note, Record};

/// Something that can be taken down.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Subject {
    /// An account, by its number: it is suspended.
    Account(String),
    /// Everything that a gallery has.
    Gallery(GalleryId),
    /// Something that the gallery shows.
    Shown(Id),
    /// A script of a code host, by its path here.
    Script(String),
}

/// What came of taking something down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Down {
    pub was: Was,
    /// Other scripts that had the same bytes, and are down with it.
    pub also: Vec<String>,
    /// What an administrator is told when it could not be noted beside the database. It is down all the same.
    pub unnoted: Option<String>,
}

/// What something was before.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Was {
    There,
    Down,
    /// The hub did not have it. What a gallery or a code host has can be down before the hub fetches it.
    Absent,
}

/// What an administrator does when the record cannot be read or written.
const REMEDY: &str = "Make it a file that the hub's user can read and write, or move it aside; the hub's next start then notes again what the database has taken down.";

/// Takes something down for everybody.
pub async fn take_down(kit: &Arc<Kit>, subject: Subject) -> Answer<Down> {
    let of = Arc::clone(kit);
    let change = kit.change_all(move |all| {
        let marks = Marks::of(&of, all);
        let (was, Marked { sha256, also, .. }) = match marks.all()?.remove(&subject) {
            Some(note) => (Was::Down, Marked { sha256: note.sha256, ..Marked::default() }),
            None => {
                let marked = marks.take_down(&subject, None)?;
                (if marked.changed { Was::There } else { Was::Absent }, marked)
            }
        };
        let note = Note { is_down: true, at: all.now(), sha256 };
        let noted = Record::read(&of).and_then(|mut record| {
            let subjects = also.iter().cloned().map(Subject::Script).chain([subject]);
            record.notes.extend(subjects.map(|subject| (subject, note.clone())));
            record.write()
        });
        let unnoted = |why| format!("Could not note it in {why}; the hub notes it at its next start, and a backup restored before then brings it back.");
        Ok(Down { was, also, unnoted: noted.err().map(unnoted) })
    });
    change.await
}

/// Lifts that again. What comes back is all that was down until now: nothing, or the thing itself, and with a script those
/// that were down for having its bytes. What cannot be noted is not lifted, as the hub would take it down again.
pub async fn lift(kit: &Arc<Kit>, subject: Subject) -> Answer<Vec<Subject>> {
    let of = Arc::clone(kit);
    let change = kit.change_all(move |all| {
        let up = Marks::of(&of, all).lift(&subject)?;
        let note = Note { is_down: false, at: all.now(), sha256: None };
        let noted = Record::read(&of).and_then(|mut record| {
            // Only the record may have it down, when the database was just brought back.
            if let Some(known) = record.notes.get_mut(&subject) {
                *known = note.clone();
            }
            record.notes.extend(up.iter().map(|subject| (subject.clone(), note.clone())));
            record.write()
        });
        let not_lifted = |why| format!("could not note it in {why}, so nothing was lifted. {REMEDY} Then lift it again.");
        noted.map_err(|why| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, "not_noted", not_lifted(why)))?;
        Ok(up)
    });
    change.await
}

/// Has everything down that is to be, before anybody is served, and forgets the accounts that are deleted.
pub(crate) fn begin(kit: &Arc<Kit>, starters: &Arc<Starters>) {
    let (of, starters) = (Arc::clone(kit), Arc::clone(starters));
    let done = kit.change_all(move |all| take_down_again(&of, &starters, &Marks::of(&of, all)));
    let log = kit.log.clone();
    kit.work.begin(async move {
        if let Err(error) = done.await {
            log.warn("takedown.failed", &[("error", &error)]);
        }
    });
    let of = Arc::downgrade(kit);
    kit.on(move |Deleted { account }: &Deleted| {
        let Some(kit) = of.upgrade() else { return };
        let (of, account) = (Arc::clone(&kit), Subject::Account(account.to_string()));
        _ = kit.change_all(move |_| {
            let forgotten = Record::read(&of).and_then(|mut record| record.notes.remove(&account).map_or(Ok(()), |_| record.write()));
            forgotten.unwrap_or_else(|why| not_kept(&of, &why));
            Ok(())
        });
    });
}

/// Takes down what the record has down and the database has not, and notes what the database has down and the record does
/// not know. That is so when it could not be noted, or was taken down before there was a record.
fn take_down_again(kit: &Kit, starters: &Starters, marks: &Marks<'_>) -> Answer<()> {
    let mut record = match Record::read(kit) {
        Ok(record) => record,
        Err(why) => {
            not_kept(kit, &why);
            return Ok(());
        }
    };
    if record.skipped > 0 {
        kit.log.warn("takedown.file-lines-skipped", &[("lines", &record.skipped)]);
    }
    let down = marks.all()?;
    for (subject, note) in &record.notes {
        // The log writes an account like this.
        let named = if let Subject::Account(account) = subject { format!("@{account}") } else { subject.to_string() };
        let (kind, since) = (subject.kind(), note.at);
        match (note.is_down, down.contains_key(subject)) {
            // It stays noted for a build that has the starter again.
            (true, false) if matches!(subject, Subject::Shown(Id::Starter(name)) if starters.get(name).is_none()) => {}
            (true, false) => match marks.take_down(subject, note.sha256.as_ref()) {
                Ok(marked) if marked.changed || !subject.is_a_row() => kit.log.info("takedown.restored", &[("kind", &kind), ("subject", &named), ("since", &since)]),
                // Nothing brought it back so far.
                Ok(_) => {}
                Err(error) => kit.log.warn("takedown.failed", &[("kind", &kind), ("subject", &named), ("error", &error)]),
            },
            (false, true) => {
                let remedy = "the database is from before it was lifted: lift it again, with unsuspend, library restore, galleries show or mirror unblock";
                kit.log.warn("takedown.lifted-but-down", &[("kind", &kind), ("subject", &named), ("since", &since), ("remedy", &remedy)]);
            }
            _ => {}
        }
    }
    let before = record.notes.len();
    for (subject, note) in down {
        record.notes.entry(subject).or_insert(note);
    }
    if record.skipped > 0 || record.notes.len() > before {
        record.write().unwrap_or_else(|why| not_kept(kit, &why));
    }
    Ok(())
}

fn not_kept(kit: &Kit, why: &str) {
    kit.log.warn("takedown.file-failed", &[("why", &why), ("remedy", &REMEDY)]);
}

impl Subject {
    fn kind(&self) -> &'static str {
        match self {
            Self::Account(_) => "account",
            Self::Gallery(_) => "gallery",
            Self::Shown(_) => "library",
            Self::Script(_) => "mirror",
        }
    }

    /// Reads one as it is written, with its kind.
    fn read(kind: &str, text: String) -> Option<Self> {
        const MOST: usize = 4096;
        if text.is_empty() || text.len() > MOST || text.contains(char::is_control) {
            return None;
        }
        match kind {
            "account" => Some(Self::Account(text)),
            "gallery" => text.parse().ok().map(Self::Gallery),
            "library" => text.parse().ok().map(Self::Shown),
            "mirror" => Some(Self::Script(text)),
            _ => None,
        }
    }

    /// Whether it is marked in its own row, and so can only be down while that is there.
    fn is_a_row(&self) -> bool {
        matches!(self, Self::Account(_) | Self::Shown(Id::Offer(_)))
    }
}

/// Its id, or its path.
impl fmt::Display for Subject {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Account(text) | Self::Script(text) => f.write_str(text),
            Self::Gallery(gallery) => gallery.fmt(f),
            Self::Shown(id) => id.fmt(f),
        }
    }
}
