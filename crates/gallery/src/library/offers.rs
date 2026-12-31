//! What is stored of the library, as one question about all accounts sees it: what people offer, the copies that their
//! workspaces prepared, and how often the starters were taken.
//!
//! Of an offer only the newest version has its files; an older one stays as a record of what was agreed to and when.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use rusqlite::{Connection, OptionalExtension as _, Params, Row, params};
use serde_json::to_string;
use tilee_check::gallery::Worded;
use tilee_check::{Copy, Left, Project};
use tilee_kit::secrets::random;
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::names::TileName;
use tilee_rules::taken::{EXAMPLE, File, PLAYBOOK};

use super::entry::{Facts, Words};
use crate::ids::Id;
use crate::proposals::Thing;
use crate::withdrawn::Withdrawn;
use crate::{json, tile};

type Result<T> = rusqlite::Result<T>;

/// An account may offer so many tiles.
const OFFERS: u32 = 50;
/// It may do so this many times an hour.
const OFFERS_AN_HOUR: u32 = 10;
/// It may take something this many times an hour.
const TAKES_AN_HOUR: u32 = 60;
/// So many copies are kept for it.
const PREPARED: u32 = 50;
const HOUR: Duration = Duration::from_hours(1);
/// What is counted against the hour.
const OFFER: &str = "offer";
const TAKE: &str = "take";

pub struct Offers<'a> {
    db: &'a Connection,
    now: Time,
}

/// A tile that somebody offers, in its newest version.
pub struct Offer {
    pub id: String,
    /// Whose it is, and what they are called.
    pub account: Arc<str>,
    pub owner: String,
    /// The tile of theirs that it was made of.
    pub tile: TileName,
    pub taken: u32,
    pub facts: Facts,
    pub project: Option<Project>,
    pub files: Vec<File>,
    /// The hash of what its owner was shown when they said yes.
    pub hash: String,
    /// An administrator took it down.
    pub is_removed: bool,
    /// Whether everybody is shown it: it is not removed, and its owner not suspended.
    pub is_shown: bool,
}

/// The same in few words, for a list of all.
pub struct Listed {
    pub id: String,
    pub account: Arc<str>,
    pub owner: String,
    pub tile: TileName,
    pub version: u32,
    pub taken: u32,
}

/// The same for whoever runs the server.
pub struct Record {
    pub id: String,
    pub version: u32,
    pub title: String,
    pub owner: String,
    pub handle: String,
    pub has_script: bool,
    /// Whom its script asks.
    pub contacts: Vec<String>,
    pub at: String,
    pub taken: u32,
    /// When it was taken down.
    pub removed: Option<String>,
}

/// What there is about a starter.
#[derive(Clone, Copy, Default)]
pub struct AboutStarter {
    pub taken: u32,
    /// An administrator hid it.
    pub hidden: bool,
}

/// A copy of a tile that the builder prepared for others, as the workspace sent it.
pub struct Prepared {
    pub commit: String,
    pub files: Vec<File>,
    /// What the workspace left out.
    pub left: Vec<Left>,
    /// The workspace's own name for this state of it.
    pub hash: String,
    pub at: String,
}

const FACTS: &str = "v.version, v.title, v.description, v.contacts, v.wants_secrets, v.has_script, v.size, v.offered_at, v.project";

impl<'a> Offers<'a> {
    pub fn of(everyone: &'a Everyone<'_>) -> Self {
        Self { db: everyone.db(), now: everyone.now() }
    }

    /// All that everybody is shown.
    pub fn listed(&self) -> Result<Vec<Listed>> {
        let sql = "SELECT e.id, e.user_id, u.name, e.widget, e.version, e.taken FROM library_entries e JOIN standing u ON u.id = e.user_id WHERE e.removed_at IS NULL";
        self.all(sql, [], |row| Ok(Listed { id: row.get(0)?, account: row.get(1)?, owner: row.get(2)?, tile: tile(row, 3)?, version: row.get(4)?, taken: row.get(5)? }))
    }

    /// What this version of an offer says of itself, and the project that goes with it. None when it is withdrawn.
    pub fn facts(&self, id: &str, version: u32) -> Result<Option<(Facts, Option<Project>)>> {
        let sql = format!(
            "SELECT {FACTS}, EXISTS (SELECT 1 FROM json_each(v.files) WHERE json_extract(value, '$.path') = '{PLAYBOOK}') FROM library_versions v WHERE v.entry_id = ? AND v.version = ?"
        );
        self.db.prepare_cached(&sql)?.query_row(params![id, version], |row| facts(row, row.get(9)?)).optional()
    }

    /// An offer with all that belongs to it, also one that nobody is shown.
    pub fn offer(&self, id: &str) -> Result<Option<Offer>> {
        self.whole("e.id = ?", [id])
    }

    /// Whether an account offers this tile of its own.
    pub fn is_offered(&self, account: &str, tile: &str) -> Result<bool> {
        let sql = "SELECT EXISTS (SELECT 1 FROM library_entries WHERE user_id = ? AND widget = ? AND removed_at IS NULL)";
        self.db.prepare_cached(sql)?.query_row([account, tile], |row| row.get(0))
    }

    /// What an account offers, or did until it was taken down, of its tile.
    pub fn of_tile(&self, account: &str, tile: &str) -> Result<Option<Offer>> {
        self.whole("e.user_id = ? AND e.widget = ?", [account, tile])
    }

    fn whole(&self, which: &str, values: impl Params) -> Result<Option<Offer>> {
        let sql = format!(
            "SELECT {FACTS}, e.id, e.user_id, u.name, e.widget, e.taken, v.files, v.shown, e.removed_at IS NOT NULL, EXISTS (SELECT 1 FROM standing s WHERE s.id = u.id)
             FROM library_entries e JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version JOIN users u ON u.id = e.user_id WHERE {which}"
        );
        let offer = |row: &Row<'_>| {
            let files: Vec<File> = json(row, 14)?;
            let (facts, project) = facts(row, files.iter().any(|file| file.path == PLAYBOOK))?;
            let is_removed = row.get(16)?;
            Ok(Offer {
                id: row.get(9)?,
                account: row.get(10)?,
                owner: row.get(11)?,
                tile: tile(row, 12)?,
                taken: row.get(13)?,
                facts,
                project,
                files,
                hash: row.get(15)?,
                is_removed,
                is_shown: !is_removed && row.get(17)?,
            })
        };
        self.db.prepare_cached(&sql)?.query_row(values, offer).optional()
    }

    /// Whether the account may offer this tile now; why not otherwise.
    pub(crate) fn may_offer(&self, account: &str, tile: &str) -> Answer<()> {
        let there = self.db.prepare_cached("SELECT removed_at IS NOT NULL FROM library_entries WHERE user_id = ? AND widget = ?")?.query_row([account, tile], |row| row.get(0));
        match there.optional()? {
            Some(true) => return Err(Refusal::conflict("entry_removed", "an administrator removed this entry; withdraw it before offering this widget again")),
            Some(false) => {}
            None if self.count("SELECT COUNT(*) FROM library_entries WHERE user_id = ?", [account])? >= OFFERS => {
                return Err(Refusal::conflict("too_many_entries", format!("an account has at most {OFFERS} entries in the library")));
            }
            None => {}
        }
        self.may_offer_now(account)
    }

    /// Whether the account did not offer too much in the last hour.
    fn may_offer_now(&self, account: &str) -> Answer<()> {
        if self.in_an_hour(account, OFFER)? < OFFERS_AN_HOUR { Ok(()) } else { Err(too_many("too_many_offers", format!("at most {OFFERS_AN_HOUR} offers an hour"))) }
    }

    /// Counts that an account offers something that is stored elsewhere.
    pub fn offers(&self, account: &str) -> Answer<()> {
        self.may_offer_now(account)?;
        Ok(self.log(account, OFFER)?)
    }

    /// Whether the account may take something now; why not otherwise.
    pub(crate) fn may_take(&self, account: &str) -> Answer<()> {
        if self.in_an_hour(account, TAKE)? < TAKES_AN_HOUR { Ok(()) } else { Err(too_many("too_many_takes", format!("at most {TAKES_AN_HOUR} takes an hour"))) }
    }

    /// Counts that an account takes something.
    pub fn takes(&self, account: &str) -> Answer<()> {
        self.may_take(account)?;
        Ok(self.log(account, TAKE)?)
    }

    /// How often an account did something in the last hour. What it withdrew since counts as well.
    fn in_an_hour(&self, account: &str, kind: &str) -> Result<u32> {
        self.count("SELECT COUNT(*) FROM library_log WHERE user_id = ? AND kind = ? AND at > ?", [account, kind, &(self.now - HOUR).to_string()])
    }

    fn log(&self, account: &str, kind: &str) -> Result<()> {
        self.change("INSERT INTO library_log (user_id, kind, at) VALUES (?, ?, ?)", [account, kind, &self.now.to_string()])?;
        self.change("DELETE FROM library_log WHERE at < ?", [self.now.days_before(1).to_string()]).map(drop)
    }

    /// A tile of an offer or a starter came on somebody's board. An offer counts who else takes it.
    pub fn was_taken(&self, id: &Id, by: &str) -> Result<()> {
        match id {
            Id::Offer(id) => self.change("UPDATE library_entries SET taken = taken + 1 WHERE id = ? AND user_id <> ?", [&**id, by]),
            Id::Starter(name) => {
                self.change("INSERT INTO library_starters (name, hidden_at, taken) VALUES (?, NULL, 1) ON CONFLICT (name) DO UPDATE SET taken = taken + 1", [&**name])
            }
            Id::Idea(..) | Id::Project(..) | Id::Look(..) | Id::LookOffer(_) => Ok(0),
        }
        .map(drop)
    }

    /// Offers a copy to everybody, as the first or the next version of what the account offers of this tile, or did until it
    /// withdrew it. `by` is the person who said yes to the text of this name, also where they act for the account.
    pub fn put(&self, account: &str, tile: &TileName, copy: &Copy, (by, consent): (&str, &str)) -> Answer<String> {
        let at = self.now.to_string();
        let there = self.db.prepare_cached("SELECT id, version FROM library_entries WHERE user_id = ? AND widget = ?")?;
        let there: Option<(String, u32)> = { there }.query_row([account, &**tile], |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
        let (id, version) = match there {
            Some((id, version)) => {
                self.change("UPDATE library_versions SET files = '[]', example = 'null' WHERE entry_id = ?", [&id])?;
                self.change("UPDATE library_entries SET version = ?2 WHERE id = ?1", params![id, version + 1])?;
                (id, version + 1)
            }
            None => {
                let before = Withdrawn::again(self.db, account, Thing::Tile, tile)?;
                let Withdrawn { id, version, taken } = before.unwrap_or_else(|| Withdrawn { id: format!("le_{}", random::<9>()), version: 0, taken: 0 });
                let sql = "INSERT INTO library_entries (id, user_id, widget, version, created_at, taken) VALUES (?, ?, ?, ?, ?, ?)";
                self.change(sql, params![id, account, &**tile, version + 1, at, taken])?;
                (id, version + 1)
            }
        };
        self.change(
            "INSERT INTO library_versions
               (entry_id, version, title, description, files, example, contacts, wants_secrets, has_script, size, shown, consent, offered_by, offered_at, project)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                id,
                version,
                copy.title,
                copy.description,
                to_string(&copy.files)?,
                copy.file(EXAMPLE).unwrap_or("null"),
                to_string(&copy.contacts)?,
                to_string(&copy.wants_secrets)?,
                copy.has_script(),
                copy.size() as i64,
                copy.hash(),
                consent,
                by,
                at,
                copy.project.as_ref().map(to_string).transpose()?
            ],
        )?;
        self.change("DELETE FROM library_vectors WHERE entry_id = ?", [&id])?;
        self.log(account, OFFER)?;
        Ok(id)
    }

    /// Takes back what an account offered: all of it goes, and what was proposed of it and never sent to the gallery. Offered
    /// again, it goes on from its last version, unless an administrator took it down. False when the account offers no such
    /// thing.
    pub fn withdraw(&self, account: &str, id: &str) -> Result<bool> {
        let sql = "DELETE FROM library_entries WHERE id = ? AND user_id = ? RETURNING widget, version, taken, removed_at IS NOT NULL";
        let gone = self.db.prepare_cached(sql)?.query_row([id, account], |row| {
            let is_removed: bool = row.get(3)?;
            Ok((row.get::<_, String>(0)?, (!is_removed).then_some(Withdrawn { id: id.to_owned(), version: row.get(1)?, taken: row.get(2)? })))
        });
        let Some((tile, withdrawn)) = gone.optional()? else { return Ok(false) };
        if let Some(withdrawn) = withdrawn {
            withdrawn.keep(self.db, account, Thing::Tile, &tile)?;
        }
        self.change("DELETE FROM library_vectors WHERE entry_id = ?", [id])?;
        self.change("DELETE FROM gallery_proposals WHERE entry_id = ? AND state IN ('waiting', 'declined', 'refused')", [id])?;
        Ok(true)
    }

    // For whoever runs the server

    /// All that is offered, the newest first, and what was taken down as well.
    pub fn records(&self) -> Result<Vec<Record>> {
        let sql = "SELECT e.id, e.version, v.title, u.name, u.handle, v.has_script, v.contacts, v.offered_at, e.taken, e.removed_at
                   FROM library_entries e JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version JOIN users u ON u.id = e.user_id
                   ORDER BY v.offered_at DESC, e.id";
        self.all(sql, [], |row| {
            Ok(Record {
                id: row.get(0)?,
                version: row.get(1)?,
                title: row.get(2)?,
                owner: row.get(3)?,
                handle: row.get(4)?,
                has_script: row.get(5)?,
                contacts: json(row, 6)?,
                at: row.get(7)?,
                taken: row.get(8)?,
                removed: row.get(9)?,
            })
        })
    }

    pub fn has(&self, id: &str) -> Result<bool> {
        self.db.prepare_cached("SELECT 1 FROM library_entries WHERE id = ?")?.exists([id])
    }

    /// The starters that somebody took or an administrator hid, by name.
    pub fn starters(&self) -> Result<HashMap<String, AboutStarter>> {
        let starters =
            self.all("SELECT name, taken, hidden_at IS NOT NULL FROM library_starters", [], |row| Ok((row.get(0)?, AboutStarter { taken: row.get(1)?, hidden: row.get(2)? })))?;
        Ok(starters.into_iter().collect())
    }

    // Prepared copies

    pub fn prepared(&self, account: &str, tile: &str) -> Result<Option<Prepared>> {
        let sql = "SELECT commit_sha, files, problems, hash, uploaded_at FROM library_prepared WHERE user_id = ? AND widget = ?";
        let prepared = |row: &Row<'_>| Ok(Prepared { commit: row.get(0)?, files: json(row, 1)?, left: Left::read(&json(row, 2)?), hash: row.get(3)?, at: row.get(4)? });
        self.db.prepare_cached(sql)?.query_row([account, tile], prepared).optional()
    }

    /// The tiles that an account has copies of, with the workspace's name for the state of each.
    pub fn all_prepared(&self, account: &str) -> Result<Vec<(String, String)>> {
        self.all("SELECT widget, hash FROM library_prepared WHERE user_id = ? ORDER BY widget", [account], |row| Ok((row.get(0)?, row.get(1)?)))
    }

    /// The copies that came since then and were not offered after they came: the tile, the state and when.
    pub fn not_offered(&self, account: &str, since: Time) -> Result<Vec<(String, String, Time)>> {
        let sql = "SELECT p.widget, p.hash, p.uploaded_at FROM library_prepared p
                     LEFT JOIN library_entries e ON e.user_id = p.user_id AND e.widget = p.widget LEFT JOIN library_versions v ON v.entry_id = e.id AND v.version = e.version
                   WHERE p.user_id = ? AND p.uploaded_at >= ? AND (v.offered_at IS NULL OR v.offered_at < p.uploaded_at) ORDER BY p.uploaded_at DESC";
        let copies = self.all(sql, [account, &since.to_string()], |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?)))?;
        Ok(copies.into_iter().filter_map(|(tile, hash, at)| Some((tile, hash, at.parse().ok()?))).collect())
    }

    /// Keeps a copy in the place of the one before. False when it is the same.
    pub fn prepare(&self, account: &str, tile: &str, copy: &Prepared) -> Answer<bool> {
        let before = self.prepared(account, tile)?;
        if before.is_none() && self.count("SELECT COUNT(*) FROM library_prepared WHERE user_id = ?", [account])? >= PREPARED {
            return Err(Refusal::conflict("too_many_prepared", format!("the hub keeps at most {PREPARED} prepared copies of an account")));
        }
        self.change(
            "INSERT OR REPLACE INTO library_prepared (user_id, widget, commit_sha, files, problems, hash, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![account, tile, copy.commit, to_string(&copy.files)?, to_string(&copy.left)?, copy.hash, copy.at],
        )?;
        Ok(before.is_none_or(|before| before.hash != copy.hash || before.files != copy.files))
    }

    /// The workspace has a copy no more. False when there was none.
    pub(crate) fn unprepare(&self, account: &str, tile: &str) -> Result<bool> {
        Ok(self.change("DELETE FROM library_prepared WHERE user_id = ? AND widget = ?", [account, tile])? > 0)
    }

    fn all<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> Result<T>) -> Result<Vec<T>> {
        self.db.prepare_cached(sql)?.query_map(values, read)?.collect()
    }

    fn count(&self, sql: &str, values: impl Params) -> Result<u32> {
        self.db.prepare_cached(sql)?.query_one(values, |row| row.get(0))
    }

    fn change(&self, sql: &str, values: impl Params) -> Result<usize> {
        self.db.prepare_cached(sql)?.execute(values)
    }
}

fn too_many(code: &str, why: String) -> Refusal {
    Refusal::new(StatusCode::TOO_MANY_REQUESTS, code, why)
}

/// The columns of [`FACTS`].
fn facts(row: &Row<'_>, has_playbook: bool) -> Result<(Facts, Option<Project>)> {
    let version: u32 = row.get(0)?;
    let words = Words { title: row.get(1)?, description: row.get(2)?, size: row.get::<_, u32>(6)? as usize };
    let facts = Facts {
        version,
        tags: Vec::new(),
        has_script: row.get(5)?,
        contacts: json(row, 3)?,
        wants_secrets: json(row, 4)?,
        has_playbook,
        words: Worded { en: words, de: None },
        credit: None,
        offered_at: Some(row.get(7)?),
    };
    let project = row.get::<_, Option<String>>(8)?.map(|_| json(row, 8)).transpose()?;
    Ok((facts, project))
}
