//! Where the database has that something is down: each table that knows of it, and none besides this file changes that.

use std::collections::BTreeMap;
use std::sync::Arc;

use rusqlite::{Params, Row};
use tilee_kit::{Answer, Everyone, Kit, Time};
use tilee_rules::hash::Sha256;
use tilee_scripts::Block;

use super::{Note, Subject};
use crate::ids::Id;

pub struct Marks<'a> {
    kit: &'a Arc<Kit>,
    all: &'a Everyone<'a>,
}

/// What came of taking something down.
#[derive(Default)]
pub struct Marked {
    /// Whether the hub had it, and it was not down.
    pub changed: bool,
    /// The hash of a script's bytes, if it is known, and the other scripts that had the same and are down with it.
    pub sha256: Option<Sha256>,
    pub also: Vec<String>,
}

impl<'a> Marks<'a> {
    pub fn of(kit: &'a Arc<Kit>, all: &'a Everyone<'a>) -> Self {
        Self { kit, all }
    }

    /// Everything that is down.
    pub fn all(&self) -> Answer<BTreeMap<Subject, Note>> {
        let mut down = BTreeMap::new();
        // Only what is no id of this hub's is left out, and that is nowhere.
        let mut add = |subject: Option<Subject>, at: Time, sha256| down.extend(subject.map(|subject| (subject, Note { is_down: true, at, sha256 })));
        for (kind, sql) in [
            ("account", "SELECT id, suspended_at FROM users WHERE suspended_at IS NOT NULL"),
            ("library", "SELECT id, removed_at FROM library_entries WHERE removed_at IS NOT NULL"),
            ("library", "SELECT 'st_' || name, hidden_at FROM library_starters WHERE hidden_at IS NOT NULL"),
            ("library", "SELECT 'gi_' || gallery || '_' || name, hidden_at FROM gallery_marks WHERE hidden_at IS NOT NULL AND name <> ''"),
            ("library", "SELECT id, removed_at FROM look_offers WHERE removed_at IS NOT NULL"),
            ("library", "SELECT 'gl_' || gallery || '_' || name, hidden_at FROM gallery_look_marks WHERE hidden_at IS NOT NULL"),
            ("library", "SELECT 'gj_' || gallery || '_' || name, hidden_at FROM gallery_project_marks"),
            ("gallery", "SELECT gallery, hidden_at FROM gallery_marks WHERE hidden_at IS NOT NULL AND name = ''"),
        ] {
            let mut rows = self.all.db().prepare_cached(sql)?;
            for row in rows.query_map([], |row: &Row<'_>| Ok((row.get(0)?, row.get(1)?)))? {
                let (subject, at): (String, String) = row?;
                add(Subject::read(kind, subject), at.parse().unwrap_or(self.all.now()), None);
            }
        }
        for script in tilee_scripts::blocked(self.all)? {
            add(Some(Subject::Script(script.path)), script.since, script.sha256);
        }
        Ok(down)
    }

    /// Takes something down that is not. `known` is the hash of a script's bytes, for a database that has never seen them.
    pub fn take_down(&self, subject: &Subject, known: Option<&Sha256>) -> Answer<Marked> {
        let now = self.all.now().to_string();
        let changed = match subject {
            Subject::Account(account) => self.all.suspend(account, true)?,
            Subject::Shown(Id::Offer(id)) => self.change("UPDATE library_entries SET removed_at = ?2 WHERE id = ?1", [id, &now])?,
            Subject::Shown(Id::Starter(name)) => {
                let sql = "INSERT INTO library_starters (name, hidden_at) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET hidden_at = excluded.hidden_at";
                self.change(sql, [&**name, &now])?
            }
            Subject::Shown(Id::LookOffer(id)) => self.change("UPDATE look_offers SET removed_at = ?2 WHERE id = ?1", [id, &now])?,
            Subject::Shown(Id::Idea(gallery, name)) => self.hide("gallery_marks", [gallery.as_str(), name, &now])?,
            Subject::Shown(Id::Look(gallery, name)) => self.hide("gallery_look_marks", [gallery.as_str(), name, &now])?,
            Subject::Gallery(gallery) => self.hide("gallery_marks", [gallery.as_str(), "", &now])?,
            Subject::Shown(Id::Project(gallery, name)) => {
                self.change("INSERT INTO gallery_project_marks (gallery, name, hidden_at) VALUES (?, ?, ?)", [gallery.as_str(), &**name, &now])?
            }
            Subject::Script(path) => {
                let Block { was_kept, sha256, also } = tilee_scripts::block(self.kit, self.all, path, known)?;
                return Ok(Marked { changed: was_kept, sha256, also });
            }
        };
        Ok(Marked { changed, ..Marked::default() })
    }

    /// The operator's command that takes that back.
    pub(crate) fn lifted_by(&self, subject: &Subject) -> Answer<String> {
        Ok(match subject {
            Subject::Account(account) => format!("unsuspend {}", self.all.handle(account)?.unwrap_or_default()),
            Subject::Gallery(gallery) => format!("galleries show {gallery}"),
            Subject::Shown(id) => format!("library restore {id}"),
            Subject::Script(path) => format!("mirror unblock {path}"),
        })
    }

    /// Takes that back. What comes back is all that was down until now: nothing, or the thing itself, and with a script
    /// those that were down for having its bytes.
    pub fn lift(&self, subject: &Subject) -> Answer<Vec<Subject>> {
        let changed = match subject {
            Subject::Account(account) => self.all.suspend(account, false)?,
            Subject::Shown(Id::Offer(id)) => self.change("UPDATE library_entries SET removed_at = NULL WHERE id = ? AND removed_at IS NOT NULL", [id])?,
            Subject::Shown(Id::Starter(name)) => self.change("UPDATE library_starters SET hidden_at = NULL WHERE name = ? AND hidden_at IS NOT NULL", [&**name])?,
            Subject::Shown(Id::LookOffer(id)) => self.change("UPDATE look_offers SET removed_at = NULL WHERE id = ? AND removed_at IS NOT NULL", [id])?,
            Subject::Shown(Id::Idea(gallery, name)) => self.show("gallery_marks", [gallery.as_str(), name])?,
            Subject::Shown(Id::Look(gallery, name)) => self.show("gallery_look_marks", [gallery.as_str(), name])?,
            Subject::Gallery(gallery) => self.show("gallery_marks", [gallery.as_str(), ""])?,
            Subject::Shown(Id::Project(gallery, name)) => self.change("DELETE FROM gallery_project_marks WHERE gallery = ? AND name = ?", [gallery.as_str(), &**name])?,
            Subject::Script(path) => return Ok(tilee_scripts::unblock(self.all, path)?.into_iter().map(Subject::Script).collect()),
        };
        Ok(changed.then(|| subject.clone()).into_iter().collect())
    }

    /// Hides from now on what a gallery has of this name, or with no name all that it has.
    fn hide(&self, marks: &str, gallery_name_now: [&str; 3]) -> Answer<bool> {
        let sql = format!("INSERT INTO {marks} (gallery, name, hidden_at) VALUES (?, ?, ?) ON CONFLICT (gallery, name) DO UPDATE SET hidden_at = excluded.hidden_at");
        self.change(&sql, gallery_name_now)
    }

    fn show(&self, marks: &str, gallery_and_name: [&str; 2]) -> Answer<bool> {
        self.change(&format!("UPDATE {marks} SET hidden_at = NULL WHERE gallery = ? AND name = ? AND hidden_at IS NOT NULL"), gallery_and_name)
    }

    fn change(&self, sql: &str, params: impl Params) -> Answer<bool> {
        Ok(self.all.db().prepare_cached(sql)?.execute(params)? > 0)
    }
}
