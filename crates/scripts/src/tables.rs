//! What is stored of the scripts (`crates/storage/src/directory/tile_libraries.sql`), as one question about all accounts
//! sees it.

use std::sync::Arc;

use rusqlite::{Connection, OptionalExtension as _, Params, Row, params};
use tilee_kit::{Everyone, Time};
use tilee_rules::hash::{Sha256, sha256};
use tilee_views::View;

use crate::address::ScriptPath;
use crate::admin::Blocked;
use crate::bounds::{Amount, Stock, Whose};
use crate::failed::Reason;

type Result<T> = rusqlite::Result<T>;

pub struct Tables<'a> {
    db: &'a Connection,
    now: Time,
}

/// What became of a script.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    Kept {
        bytes: i64,
        sha256: String,
        /// Whether it names more parts than are followed.
        more: bool,
    },
    /// It could not be had, and is asked for again from `again` on.
    Failed { reason: Reason, again: Time },
    /// An administrator took it down.
    Blocked,
}

/// An account that had scripts fetched today.
pub struct Fetcher {
    pub account: String,
    pub own: Amount,
    pub shown: Amount,
}

impl<'a> Tables<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    pub fn now(&self) -> Time {
        self.now
    }

    // The names

    /// Whether scripts are fetched for an account: one that is suspended or being deleted is as if it were not there.
    pub fn is_served(&self, account: &str) -> Result<bool> {
        self.is("SELECT 1 FROM standing WHERE id = ?", [account])
    }

    /// The scripts that an account names, at most so many.
    pub fn names(&self, account: &str, whose: Whose, most: u32) -> Result<Vec<Arc<str>>> {
        self.all("SELECT DISTINCT path FROM tile_library_names WHERE user_id = ? AND (view = 'shown') = ? LIMIT ?", params![account, whose == Whose::Shown, most], |row| row.get(0))
    }

    /// Puts what a view of an account's board names in the place of what it named, unless that is the same.
    pub fn name(&self, account: &str, view: View, scripts: &[Arc<str>]) -> Result<()> {
        let (view, digest) = (view.to_string(), sha256(scripts.join("\n").as_bytes()));
        let read = "SELECT 1 FROM users WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM tile_library_views WHERE user_id = ?1 AND view = ?2 AND digest = ?3)";
        if !self.is(read, params![account, view, digest])? {
            return Ok(());
        }
        self.change("DELETE FROM tile_library_names WHERE user_id = ? AND view = ?", params![account, view])?;
        for script in scripts {
            self.change("INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES (?, ?, ?, ?)", params![account, view, script, self.now.0])?;
        }
        self.change(
            "INSERT INTO tile_library_views (user_id, view, digest) VALUES (?, ?, ?) ON CONFLICT (user_id, view) DO UPDATE SET digest = excluded.digest",
            params![account, view, digest],
        )?;
        Ok(())
    }

    /// Remembers what an account was shown, and of all of it the newest `most`. When it was shown is right to the hour,
    /// so that a tile which many look at is not written down each time.
    pub(crate) fn name_shown(&self, account: &str, scripts: &[Arc<str>], most: u32) -> Result<()> {
        let mut named = 0;
        for script in scripts {
            named += self.change(
                "INSERT INTO tile_library_names (user_id, view, path, named_at) SELECT id, 'shown', ?2, ?3 FROM users WHERE id = ?1
                 ON CONFLICT (user_id, view, path) DO UPDATE SET named_at = excluded.named_at WHERE named_at < excluded.named_at - 3600000",
                params![account, script, self.now.0],
            )?;
        }
        if named > 0 {
            self.change(
                "DELETE FROM tile_library_names WHERE user_id = ?1 AND view = 'shown'
                   AND path NOT IN (SELECT path FROM tile_library_names WHERE user_id = ?1 AND view = 'shown' ORDER BY named_at DESC, path LIMIT ?2)",
                params![account, most],
            )?;
        }
        Ok(())
    }

    /// Accounts of which a view's names were never read: it was stored while nobody kept them.
    pub fn unread(&self, most: u32) -> Result<Vec<Arc<str>>> {
        self.all("SELECT id FROM users u WHERE (SELECT COUNT(*) FROM tile_library_views v WHERE v.user_id = u.id) < 2 LIMIT ?", [most], |row| row.get(0))
    }

    /// The next accounts after `after` that name anything, either those that are served or the others.
    pub fn naming(&self, served: bool, after: &str) -> Result<Vec<Arc<str>>> {
        self.all(
            "SELECT id FROM users u WHERE id > ? AND EXISTS (SELECT 1 FROM tile_library_names n WHERE n.user_id = u.id)
               AND EXISTS (SELECT 1 FROM standing s WHERE s.id = u.id) = ? ORDER BY id LIMIT 100",
            params![after, served],
            |row| row.get(0),
        )
    }

    /// Forgets what an account was shown before `shown` and what was fetched before yesterday.
    pub fn forget(&self, shown: Time) -> Result<()> {
        self.change("DELETE FROM tile_library_names WHERE view = 'shown' AND named_at < ?", [shown.0])?;
        let yesterday = day(self.now.days_before(1));
        self.change("DELETE FROM tile_library_days WHERE day < ?", [&yesterday])?;
        self.change("DELETE FROM tile_library_hub_days WHERE day < ?", [&yesterday])?;
        Ok(())
    }

    // The scripts

    /// What became of a script; `None` when it was never asked for. That it was being fetched was a word of the hub
    /// before this one, which ended.
    pub fn state(&self, script: &str) -> Result<Option<State>> {
        let sql = "SELECT state, bytes, sha256, parts_more, reason, retry_at FROM tile_library_files WHERE path = ? AND state <> 'fetching'";
        self.one(sql, [script], |row| {
            Ok(match row.get_ref(0)?.as_str()? {
                "kept" => State::Kept { bytes: row.get(1)?, sha256: row.get(2)?, more: row.get(3)? },
                "blocked" => State::Blocked,
                _ => State::Failed { reason: Reason::named(row.get_ref(4)?.as_str()?), again: Time(row.get(5)?) },
            })
        })
    }

    /// Gives `each` of what a kept script names in turn. Of one that was kept long ago, some of it is in a text of its own.
    pub fn parts(&self, script: &str, mut each: impl FnMut(&str)) -> Result<()> {
        let mut parts = self.db.prepare_cached("SELECT path FROM tile_library_parts WHERE parent = ?")?;
        let mut parts = parts.query([script])?;
        while let Some(part) = parts.next()? {
            each(part.get_ref(0)?.as_str()?);
        }
        let left: Option<String> = self.one("SELECT parts_left FROM tile_library_files WHERE path = ? AND parts_left <> ''", [script], |row| row.get(0))?;
        left.iter().flat_map(|left| left.split('\n')).for_each(each);
        Ok(())
    }

    /// Stores that a script is there, with what it names. `false` when it was taken down meanwhile, or its bytes were
    /// under another path: then it is blocked as well.
    pub fn keep(&self, script: &ScriptPath, bytes: i64, sha256: &str, parts: &[ScriptPath], more: bool) -> Result<bool> {
        if self.is("SELECT 1 FROM tile_library_files WHERE sha256 = ? AND state = 'blocked'", [sha256])? {
            self.put_blocked(script.path(), sha256)?;
            return Ok(false);
        }
        let kept = self.change(
            "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at, parts_more) VALUES (?, 'kept', ?, ?, '', ?, 0, ?)
             ON CONFLICT (path) DO UPDATE SET state = 'kept', bytes = excluded.bytes, sha256 = excluded.sha256, reason = '', at = excluded.at, retry_at = 0,
               parts_left = '', parts_more = excluded.parts_more WHERE state <> 'blocked'",
            params![script.path(), bytes, sha256, self.now.0, more],
        )?;
        if kept == 0 {
            return Ok(false);
        }
        for part in parts {
            self.change("INSERT OR IGNORE INTO tile_library_parts (parent, path) VALUES (?, ?)", [script.path(), part.path()])?;
        }
        Ok(true)
    }

    pub fn fail(&self, script: &ScriptPath, reason: Reason) -> Result<()> {
        self.change(
            "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'failed', 0, '', ?, ?, ?)
             ON CONFLICT (path) DO UPDATE SET state = 'failed', bytes = 0, sha256 = '', reason = excluded.reason, at = excluded.at, retry_at = excluded.retry_at,
               parts_left = '', parts_more = 0 WHERE state <> 'blocked'",
            params![script.path(), reason.name(), self.now.0, (self.now + reason.again_after()).0],
        )?;
        Ok(())
    }

    /// The next scripts after `after`, with when they were kept or tried, but for those that are blocked.
    pub fn scripts(&self, after: &str) -> Result<Vec<(Arc<str>, Time)>> {
        self.all("SELECT path, at FROM tile_library_files WHERE path > ? AND state <> 'blocked' ORDER BY path LIMIT 50", [after], |row| Ok((row.get(0)?, Time(row.get(1)?))))
    }

    /// Forgets a script and what it names. Its bytes stay until nobody has them ([`Self::has_bytes`]).
    pub fn drop(&self, script: &str) -> Result<()> {
        self.change("DELETE FROM tile_library_files WHERE path = ?", [script])?;
        Ok(())
    }

    /// Whether a kept script has these bytes.
    pub fn has_bytes(&self, sha256: &str) -> Result<bool> {
        self.is("SELECT 1 FROM tile_library_files WHERE sha256 = ? AND state = 'kept'", [sha256])
    }

    /// Takes down a script, and every other one that has its bytes. They are what is stored of it, or else `known`. What
    /// comes back are the bytes' hash and the others.
    pub fn block(&self, script: &str, known: Option<&Sha256>) -> Result<(Option<Sha256>, Vec<String>)> {
        let had = self.one("SELECT sha256 FROM tile_library_files WHERE path = ?", [script], |row| hash(row, 0))?.flatten();
        let sha256 = had.or_else(|| known.cloned());
        self.put_blocked(script, sha256.as_deref().unwrap_or_default())?;
        let others = self.all("SELECT path FROM tile_library_files WHERE sha256 = ? AND sha256 <> '' AND state = 'kept' ORDER BY path", [sha256.as_deref()], |row| row.get(0))?;
        for other in &others {
            let other: &String = other;
            self.put_blocked(other, sha256.as_deref().unwrap_or_default())?;
        }
        Ok((sha256, others))
    }

    fn put_blocked(&self, script: &str, sha256: &str) -> Result<()> {
        self.change(
            "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'blocked', 0, ?, 'blocked', ?, 0)
             ON CONFLICT (path) DO UPDATE SET state = 'blocked', bytes = 0, sha256 = excluded.sha256, reason = 'blocked', at = excluded.at, retry_at = 0,
               parts_left = '', parts_more = 0",
            params![script, sha256, self.now.0],
        )?;
        self.change("DELETE FROM tile_library_parts WHERE parent = ?", [script])?;
        Ok(())
    }

    /// Takes back that a script was taken down, and every other one that was for having its bytes. What comes back are
    /// all of these.
    pub fn unblock(&self, script: &str) -> Result<Vec<String>> {
        let sha256: Option<String> = self.one("SELECT sha256 FROM tile_library_files WHERE path = ? AND state = 'blocked'", [script], |row| row.get(0))?;
        let sql = "DELETE FROM tile_library_files WHERE state = 'blocked' AND (path = ?1 OR (sha256 = ?2 AND sha256 <> '')) RETURNING path";
        self.all(sql, params![script, sha256], |row| row.get(0))
    }

    /// All that are down, with the hash of their bytes if it is known, and since when.
    pub fn blocked(&self) -> Result<Vec<Blocked>> {
        self.all("SELECT path, sha256, at FROM tile_library_files WHERE state = 'blocked' ORDER BY path", [], |row| {
            Ok(Blocked { path: row.get(0)?, sha256: hash(row, 1)?, since: Time(row.get(2)?) })
        })
    }

    // What is counted

    /// What was fetched for an account today.
    pub fn today(&self, account: &str, whose: Whose) -> Result<Amount> {
        let sql = match whose {
            Whose::Own => "SELECT fetches, bytes FROM tile_library_days WHERE user_id = ? AND day = ?",
            Whose::Shown => "SELECT shown_fetches, shown_bytes FROM tile_library_days WHERE user_id = ? AND day = ?",
        };
        Ok(self.one(sql, params![account, day(self.now)], |row| amount(row, 0))?.unwrap_or_default())
    }

    /// What the hub keeps, and what it fetched today.
    pub fn hub(&self) -> Result<Stock> {
        let kept = self.one("SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM tile_library_files WHERE state = 'kept'", [], |row| amount(row, 0))?;
        let today = self.one("SELECT fetches, bytes FROM tile_library_hub_days WHERE day = ?", [day(self.now)], |row| amount(row, 0))?;
        Ok(Stock { kept: kept.unwrap_or_default(), today: today.unwrap_or_default() })
    }

    /// Counts what is fetched for an account today, for it and for the hub. The hub's count stays when the account goes.
    pub fn count(&self, account: &str, whose: Whose, more: Amount) -> Result<()> {
        let sql = match whose {
            Whose::Own => {
                "INSERT INTO tile_library_days (user_id, day, fetches, bytes) SELECT id, ?2, ?3, ?4 FROM users WHERE id = ?1
                 ON CONFLICT (user_id, day) DO UPDATE SET fetches = fetches + excluded.fetches, bytes = bytes + excluded.bytes"
            }
            Whose::Shown => {
                "INSERT INTO tile_library_days (user_id, day, shown_fetches, shown_bytes) SELECT id, ?2, ?3, ?4 FROM users WHERE id = ?1
                 ON CONFLICT (user_id, day) DO UPDATE SET shown_fetches = shown_fetches + excluded.shown_fetches, shown_bytes = shown_bytes + excluded.shown_bytes"
            }
        };
        self.change(sql, params![account, day(self.now), more.scripts, more.bytes])?;
        self.change(
            "INSERT INTO tile_library_hub_days (day, fetches, bytes) VALUES (?, ?, ?)
             ON CONFLICT (day) DO UPDATE SET fetches = fetches + excluded.fetches, bytes = bytes + excluded.bytes",
            params![day(self.now), more.scripts, more.bytes],
        )?;
        Ok(())
    }

    /// Who had the most fetched today.
    pub fn fetchers(&self, most: u32) -> Result<Vec<Fetcher>> {
        self.all(
            "SELECT user_id, fetches, bytes, shown_fetches, shown_bytes FROM tile_library_days WHERE day = ?
             ORDER BY fetches + shown_fetches DESC, bytes + shown_bytes DESC, user_id LIMIT ?",
            params![day(self.now), most],
            |row| Ok(Fetcher { account: row.get(0)?, own: amount(row, 1)?, shown: amount(row, 3)? }),
        )
    }

    fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.db.prepare_cached(sql)?.execute(values)
    }

    fn is(&self, sql: &str, values: impl Params) -> Result<bool> {
        self.db.prepare_cached(sql)?.exists(values)
    }

    fn one<T>(&self, sql: &str, values: impl Params, read: impl FnOnce(&Row<'_>) -> Result<T>) -> Result<Option<T>> {
        self.db.prepare_cached(sql)?.query_row(values, read).optional()
    }

    fn all<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> Result<T>) -> Result<Vec<T>> {
        self.db.prepare_cached(sql)?.query_map(values, read)?.collect()
    }
}

fn amount(row: &Row<'_>, at: usize) -> Result<Amount> {
    Ok(Amount { scripts: row.get(at)?, bytes: row.get(at + 1)? })
}

/// The hash of a script's bytes; there is none as long as nobody knows them.
fn hash(row: &Row<'_>, at: usize) -> Result<Option<Sha256>> {
    Ok(Sha256::try_from(row.get::<_, String>(at)?).ok())
}

/// A day in UTC, `2026-12-24`.
fn day(at: Time) -> String {
    at.to_string()[..10].to_owned()
}
