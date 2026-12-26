//! What is stored of the looks that people share here, as one question about all accounts sees it.
//!
//! Of each only the newest version is kept, as the file that a gallery would have of it. Everything in that is what the hub
//! wrote after judging it.

use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension as _, Params, Row, params};
use tilee_check::gallery::Look;
use tilee_kit::secrets::random;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::names::TileName;

use crate::ids::Id;
use crate::tile;

type Result<T> = rusqlite::Result<T>;

/// An account may share so many looks.
const MOST: u32 = 24;

pub struct LookOffers<'a> {
    db: &'a Connection,
    now: Time,
}

/// A look that somebody shares.
pub struct LookOffer {
    pub id: String,
    /// Whose it is, and what they are called.
    pub account: Arc<str>,
    pub owner: String,
    pub handle: String,
    /// The look of theirs that it was made of, by its name on their board.
    pub name: TileName,
    /// Its file.
    pub text: String,
    pub at: String,
    pub taken: u32,
    /// When an administrator took it down.
    pub removed: Option<String>,
    /// Whether everybody is shown it: it is not removed, and its owner not suspended.
    pub is_shown: bool,
}

impl<'a> LookOffers<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    /// All of them, the newest first.
    pub fn all(&self) -> Result<Vec<LookOffer>> {
        self.which("", [])
    }

    pub fn one(&self, id: &str) -> Result<Option<LookOffer>> {
        Ok(self.which("WHERE o.id = ?", [id])?.pop())
    }

    fn which(&self, which: &str, values: impl Params) -> Result<Vec<LookOffer>> {
        let sql = format!(
            "SELECT o.id, o.user_id, u.name, u.handle, o.name, o.look, o.offered_at, o.taken, o.removed_at, EXISTS (SELECT 1 FROM standing s WHERE s.id = u.id)
             FROM look_offers o JOIN users u ON u.id = o.user_id {which} ORDER BY o.offered_at DESC, o.id"
        );
        let read = |row: &Row<'_>| {
            let removed: Option<String> = row.get(8)?;
            Ok(LookOffer {
                id: row.get(0)?,
                account: row.get(1)?,
                owner: row.get(2)?,
                handle: row.get(3)?,
                name: tile(row, 4)?,
                text: row.get(5)?,
                at: row.get(6)?,
                taken: row.get(7)?,
                is_shown: removed.is_none() && row.get(9)?,
                removed,
            })
        };
        self.db.prepare_cached(&sql)?.query_map(values, read)?.collect()
    }

    /// Whether the account may share this look of its board now; why not otherwise.
    pub fn may_offer(&self, account: &str, name: &str) -> Answer<()> {
        let sql = "SELECT removed_at IS NOT NULL FROM look_offers WHERE user_id = ? AND name = ?";
        match self.db.prepare_cached(sql)?.query_row([account, name], |row| row.get(0)).optional()? {
            Some(true) => Err(Refusal::conflict("entry_removed", "an administrator removed this look; take it back before you share it again")),
            None if self.count(account)? >= MOST => Err(Refusal::conflict("too_many_entries", format!("an account shares at most {MOST} looks"))),
            _ => Ok(()),
        }
    }

    fn count(&self, account: &str) -> Result<u32> {
        self.db.prepare_cached("SELECT COUNT(*) FROM look_offers WHERE user_id = ?")?.query_one([account], |row| row.get(0))
    }

    /// Shares a look with everybody, as the first or the next version of what the account shares of it. `by` is the person who
    /// said yes to the text of this name, also where they act for the account.
    pub fn put(&self, account: &str, look: &Look, (by, consent): (&str, &str)) -> Result<String> {
        let before = self.db.prepare_cached("SELECT version FROM look_offers WHERE user_id = ? AND name = ?")?.query_row([account, &look.name], |row| row.get::<_, u32>(0));
        let look = Look { version: before.optional()?.unwrap_or(0) + 1, ..look.clone() };
        let sql = "INSERT INTO look_offers (id, user_id, name, version, look, consent, offered_by, offered_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                   ON CONFLICT (user_id, name) DO UPDATE SET version = ?4, look = ?5, consent = ?6, offered_by = ?7, offered_at = ?8 RETURNING id";
        let id = format!("lo_{}", random::<9>());
        self.db.prepare_cached(sql)?.query_one(params![id, account, look.name, look.version, look.text(), consent, by, self.now.to_string()], |row| row.get(0))
    }

    /// Takes back what an account shared, and what was proposed of it and never sent to the gallery. False when the account
    /// shares no such look.
    pub fn withdraw(&self, account: &str, id: &str) -> Result<bool> {
        if self.change("DELETE FROM look_offers WHERE id = ? AND user_id = ?", [id, account])? == 0 {
            return Ok(false);
        }
        self.change("DELETE FROM gallery_proposals WHERE entry_id = ? AND state IN ('waiting', 'declined', 'refused')", [id])?;
        Ok(true)
    }

    /// Somebody took a look that is shared here. Its owner does not count.
    pub fn was_taken(&self, id: &str, by: &str) -> Result<()> {
        self.change("UPDATE look_offers SET taken = taken + 1 WHERE id = ? AND user_id <> ?", [id, by]).map(drop)
    }

    fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.db.prepare_cached(sql)?.execute(values)
    }
}

impl LookOffer {
    pub fn id(&self) -> Id {
        Id::LookOffer(self.id.clone())
    }

    /// What it is, if it is as it should be by the rules of now. This takes a while.
    pub fn read(&self) -> Option<Look> {
        Look::of_file(&format!("{}.json", self.name), self.text.as_bytes(), None).ok()
    }
}
