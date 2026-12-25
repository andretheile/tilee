use rusqlite::{OptionalExtension, params};
use schemars::JsonSchema;
use serde::Serialize;

use super::log::Said;
use super::{LISTS, MEMBERS};
use crate::directory::Everyone;
use crate::directory::people::{Known, Named};
use crate::error::Result;
use crate::time::Text;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lists {
    pub owned: Vec<OwnedList>,
    /// The lists of others that the account is on, without what those are called.
    pub member_of: Vec<MemberOf>,
}

#[derive(Debug, Serialize, JsonSchema)]
pub struct OwnedList {
    pub id: String,
    pub name: String,
    pub members: Vec<Named>,
}

#[derive(Debug, Serialize)]
pub struct MemberOf {
    pub id: String,
    pub owner: Known,
}

#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "NamedList")]
pub struct List {
    pub id: String,
    pub name: String,
}

/// A list that was deleted, and whom and what that concerns.
#[derive(Debug)]
pub struct Deleted {
    pub members: Vec<String>,
}

#[derive(Debug)]
pub struct Left {
    pub owner: String,
    pub removed: bool,
}

/// What became of a change of a list.
#[derive(Debug, PartialEq)]
pub enum Changed {
    Done,
    /// The owner has no such list.
    NoList,
    /// Another list of the owner's is called that.
    Taken,
    /// The owner has as many lists as a person may.
    TooMany,
    /// There is no such account.
    NoPerson,
    /// It is the owner's own.
    Own,
    /// They are on the list already.
    Already,
    /// The list has as many members as one may.
    Full,
}

impl Everyone<'_> {
    /// The lists an account has, and those it is on.
    pub fn lists(&self, account: &str) -> Result<Lists> {
        let mut owned: Vec<OwnedList> = self.lists_of(account)?.into_iter().map(|List { id, name }| OwnedList { id, name, members: Vec::new() }).collect();
        let mut members = self.db.prepare_cached(
            "SELECT m.list_id, u.handle, u.name FROM lists l JOIN list_members m ON m.list_id = l.id JOIN users u ON u.id = m.user_id
             WHERE l.owner_id = ? ORDER BY u.name COLLATE NOCASE, u.handle",
        )?;
        let mut members = members.query([account])?;
        while let Some(row) = members.next()? {
            let list: String = row.get(0)?;
            if let Some(list) = owned.iter_mut().find(|owned| owned.id == list) {
                list.members.push(Named { handle: row.get(1)?, name: row.get(2)? });
            }
        }
        let mut member_of = self.db.prepare_cached(
            "SELECT l.id, o.id, o.handle, o.name FROM list_members m JOIN lists l ON l.id = m.list_id JOIN users o ON o.id = l.owner_id
             WHERE m.user_id = ? ORDER BY o.name COLLATE NOCASE, o.handle, m.added_at, l.id",
        )?;
        let member_of = member_of.query_map([account], |row| Ok(MemberOf { id: row.get(0)?, owner: Known::read(row, 1)? }))?.collect::<rusqlite::Result<_>>()?;
        Ok(Lists { owned, member_of })
    }

    fn lists_of(&self, owner: &str) -> Result<Vec<List>> {
        let mut lists = self.db.prepare_cached("SELECT id, name FROM lists WHERE owner_id = ? ORDER BY name COLLATE NOCASE, id")?;
        let lists = lists.query_map([owner], |row| Ok(List { id: row.get(0)?, name: row.get(1)? }))?;
        Ok(lists.collect::<rusqlite::Result<_>>()?)
    }

    pub fn list(&self, owner: &str, list: &str) -> Result<Option<List>> {
        let mut found = self.db.prepare_cached("SELECT id, name FROM lists WHERE id = ? AND owner_id = ?")?;
        Ok(found.query_one([list, owner], |row| Ok(List { id: row.get(0)?, name: row.get(1)? })).optional()?)
    }

    /// Whose list it is, for the hub alone.
    pub fn owner_of_list(&self, list: &str) -> Result<Option<String>> {
        Ok(self.db.prepare_cached("SELECT owner_id FROM lists WHERE id = ?")?.query_one([list], |row| row.get(0)).optional()?)
    }

    /// Who is on a list of the owner's.
    pub fn members(&self, owner: &str, list: &str) -> Result<Vec<String>> {
        self.column("SELECT m.user_id FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.id = ? AND l.owner_id = ?", [list, owner])
    }

    /// The tiles that are shared with a list of the owner's.
    pub fn list_tiles(&self, owner: &str, list: &str) -> Result<Vec<String>> {
        self.column("SELECT widget FROM audience_lists WHERE owner_id = ? AND list_id = ? ORDER BY widget", [owner, list])
    }

    /// A new list, with an id that no other has.
    pub fn create_list(&self, owner: &str, id: &str, name: &str) -> Result<Changed> {
        self.change(|| {
            let has: i64 = self.db.prepare_cached("SELECT COUNT(*) FROM lists WHERE owner_id = ?")?.query_one([owner], |row| row.get(0))?;
            if has >= LISTS {
                return Ok(Changed::TooMany);
            }
            if self.has_list_called(owner, name, None)? {
                return Ok(Changed::Taken);
            }
            self.db.prepare_cached("INSERT INTO lists (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)")?.execute(params![id, owner, name, Text(self.now)])?;
            Ok(Changed::Done)
        })
    }

    pub fn rename_list(&self, owner: &str, list: &str, name: &str) -> Result<Changed> {
        self.change(|| {
            if self.list(owner, list)?.is_none() {
                return Ok(Changed::NoList);
            }
            if self.has_list_called(owner, name, Some(list))? {
                return Ok(Changed::Taken);
            }
            self.db.prepare_cached("UPDATE lists SET name = ? WHERE id = ?")?.execute([name, list])?;
            Ok(Changed::Done)
        })
    }

    fn has_list_called(&self, owner: &str, name: &str, except: Option<&str>) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM lists WHERE owner_id = ? AND name = ? COLLATE NOCASE AND id IS NOT ?")?.exists(params![owner, name, except])?)
    }

    /// Deletes a list, which ends what is shared with it, and answers with whom it had. `None` when it is not the owner's.
    pub fn delete_list(&self, owner: &str, list: &str) -> Result<Option<Deleted>> {
        self.change(|| {
            let Some(List { id, name }) = self.list(owner, list)? else { return Ok(None) };
            let members = self.members(owner, &id)?;
            for tile in self.list_tiles(owner, &id)? {
                self.note(owner, &tile, &Said::list("share.list_deleted", &name))?;
            }
            self.db.prepare_cached("DELETE FROM lists WHERE id = ?")?.execute([id])?;
            Ok(Some(Deleted { members }))
        })
    }

    pub fn add_member(&self, owner: &str, list: &str, person: &str) -> Result<Changed> {
        self.change(|| {
            if self.list(owner, list)?.is_none() {
                return Ok(Changed::NoList);
            }
            if !self.is_there(person)? {
                return Ok(Changed::NoPerson);
            }
            if person == owner {
                return Ok(Changed::Own);
            }
            let (has, is): (i64, bool) = self
                .db
                .prepare_cached("SELECT COUNT(*), COALESCE(MAX(user_id = ?), 0) FROM list_members WHERE list_id = ?")?
                .query_one([person, list], |row| Ok((row.get(0)?, row.get(1)?)))?;
            if is {
                return Ok(Changed::Already);
            }
            if has >= MEMBERS {
                return Ok(Changed::Full);
            }
            self.db.prepare_cached("INSERT INTO list_members (list_id, user_id, added_at) VALUES (?, ?, ?)")?.execute(params![list, person, Text(self.now)])?;
            Ok(Changed::Done)
        })
    }

    /// Takes somebody off a list: anybody, when the list's owner asks, and otherwise only who asks. `None`: there is no such
    /// list, for the one who asks.
    pub fn remove_member(&self, asker: &str, list: &str, person: &str) -> Result<Option<Left>> {
        self.change(|| {
            let Some(owner) = self.owner_of_list(list)?.filter(|owner| owner == asker || person == asker) else { return Ok(None) };
            let removed = self.db.prepare_cached("DELETE FROM list_members WHERE list_id = ? AND user_id = ?")?.execute([list, person])? > 0;
            // To somebody who is not on it, a list of somebody else's is not there.
            Ok((removed || owner == asker).then_some(Left { owner, removed }))
        })
    }

    /// Whether the owner shares something with this person by name, has them on a list, or shows them notes: naming them again
    /// tells the owner nothing.
    pub fn knows(&self, owner: &str, person: &str) -> Result<bool> {
        let mut knows = self.db.prepare_cached(
            "SELECT 1 FROM person_shares WHERE owner_id = ?1 AND person_id = ?2
             UNION ALL SELECT 1 FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.owner_id = ?1 AND m.user_id = ?2
             UNION ALL SELECT 1 FROM entry_shares WHERE owner_id = ?1 AND person_id = ?2",
        )?;
        Ok(knows.exists([owner, person])?)
    }

    /// Everybody whom the owner shares something with by name, or has on a list.
    pub fn known(&self, owner: &str) -> Result<Vec<Named>> {
        let mut known = self.db.prepare_cached(
            "SELECT handle, name FROM users WHERE kind = 'person' AND id IN (
               SELECT person_id FROM person_shares WHERE owner_id = ?1
               UNION SELECT m.user_id FROM list_members m JOIN lists l ON l.id = m.list_id WHERE l.owner_id = ?1 AND m.user_id <> ?1)
             ORDER BY name COLLATE NOCASE, handle",
        )?;
        let known = known.query_map([owner], |row| Ok(Named { handle: row.get(0)?, name: row.get(1)? }))?;
        Ok(known.collect::<rusqlite::Result<_>>()?)
    }
}
