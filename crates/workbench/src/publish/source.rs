//! The sources of an account, as they are kept: what each may publish, until when, and what it did last.

use std::sync::Arc;

use rusqlite::{OptionalExtension as _, Row, params};
use schemars::JsonSchema;
use serde::Serialize;
use tilee_kit::secrets::{hash, random, random_secret};
use tilee_kit::{Answer, Everyone, Refusal, Time};
use tilee_rules::clock::{self, Zone};
use tilee_rules::names::TileName;
use tilee_storage::{Named, Text};

/// How many an account has.
pub(super) const MOST: usize = 20;
pub(super) const TOKEN: &str = "bs_";

/// What a source publishes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
pub(super) enum Kind {
    /// `widget` is what a tile is called on the wire, and where it is kept.
    #[serde(rename = "widget")]
    Tile,
    #[serde(rename = "site")]
    Site,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Self::Tile => "widget",
            Self::Site => "site",
        }
    }
}

/// A program outside that publishes for an account, known by its token.
#[derive(Clone, Debug)]
pub(super) struct Source {
    pub id: Arc<str>,
    pub account: Arc<str>,
    pub name: TileName,
    tiles: Vec<TileName>,
    sites: Vec<TileName>,
    /// Whether something new from it is put on the board.
    pub places: bool,
}

/// One that works: its account is served, and its last day is not over.
const WORKS: &str = "FROM publish_sources s JOIN standing u ON u.id = s.user_id WHERE (s.ends_at IS NULL OR s.ends_at > ?)";

impl Source {
    /// The one with this token. `None` for every token that does not work, whether there ever was one or not.
    pub fn with(everyone: &Everyone<'_>, token: &str) -> Answer<Option<Self>> {
        let mut found = everyone.db().prepare_cached(&format!("SELECT s.id, s.user_id, s.name, s.widgets, s.sites, s.place {WORKS} AND s.token_hash = ?"))?;
        let read = |row: &Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?));
        let found: Option<(String, String, String, String, String, bool)> = found.query_one(params![Text(everyone.now()), hash(token)], read).optional()?;
        let Some((id, account, name, tiles, sites, places)) = found else { return Ok(None) };
        let name = name.try_into().map_err(|_| Refusal::impossible("a source has no name"))?;
        Ok(Some(Self { id: id.into(), account: account.into(), name, tiles: names(&tiles)?, sites: names(&sites)?, places }))
    }

    /// Whether it still works. What it sends takes its time, and somebody may have ended it meanwhile.
    pub fn holds(&self, everyone: &Everyone<'_>) -> Answer<bool> {
        Ok(everyone.db().prepare_cached(&format!("SELECT 1 {WORKS} AND s.id = ?"))?.exists(params![Text(everyone.now()), self.id])?)
    }

    pub(crate) fn may_publish(&self, kind: Kind, name: &TileName) -> bool {
        match kind {
            Kind::Tile => self.tiles.contains(name),
            Kind::Site => self.sites.contains(name),
        }
    }
}

fn names(list: &str) -> Answer<Vec<TileName>> {
    Ok(serde_json::from_str(list)?)
}

/// What a source did last, or what became of it.
#[derive(Clone, Debug, Serialize, JsonSchema)]
pub(super) struct Did {
    /// `widget`, `site`, or `data` for what a tile holds.
    pub kind: String,
    pub name: String,
    /// The source's own word for what it published.
    pub version: Option<String>,
    /// `taken`, `stored`, `waiting`, `lost`, or why the workspace does not have it.
    pub outcome: String,
    pub commit: Option<String>,
    /// More about that for the account's person. The source never gets it.
    pub message: Option<String>,
}

impl Did {
    /// Keeps it, unless the source was ended meanwhile.
    pub fn keep(&self, everyone: &Everyone<'_>, source: &Source) -> Answer<()> {
        let mut keep = everyone.db().prepare_cached(
            "UPDATE publish_sources SET last_at = ?, last_kind = ?, last_name = ?, last_version = ?, last_outcome = ?, last_commit = ?, last_message = ? WHERE id = ?",
        )?;
        keep.execute(params![Text(everyone.now()), self.kind, self.name, self.version, self.outcome, self.commit, self.message, source.id])?;
        Ok(())
    }

    /// What was on its way when the hub ended is not any more.
    pub(crate) fn lose_all(everyone: &Everyone<'_>) -> Answer<()> {
        everyone.db().execute("UPDATE publish_sources SET last_outcome = 'lost' WHERE last_outcome = 'waiting'", [])?;
        Ok(())
    }
}

/// A source as its account's person sees it, without anything of its token.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PublishSource")]
pub(super) struct Shown {
    id: String,
    name: String,
    widgets: Vec<TileName>,
    sites: Vec<TileName>,
    place: bool,
    /// The last day on which it may publish, as the account has its days.
    ends: Option<String>,
    /// That day is over.
    ended: bool,
    created_at: Time,
    created_by: Option<Named>,
    last: Option<Last>,
}

/// What it did last, and when.
#[derive(Debug, Serialize, JsonSchema)]
#[schemars(rename = "SourcePublish")]
struct Last {
    at: Time,
    #[serde(flatten)]
    did: Did,
}

impl Shown {
    /// All of an account, the oldest first.
    pub fn all(everyone: &Everyone<'_>, account: &str) -> Answer<Vec<Self>> {
        let mut all = everyone.db().prepare_cached(
            "SELECT s.id, s.name, s.widgets, s.sites, s.place, s.ends, s.ends_at, s.created_at, u.handle, u.name,
               s.last_at, s.last_kind, s.last_name, s.last_version, s.last_outcome, s.last_commit, s.last_message
             FROM publish_sources s LEFT JOIN users u ON u.id = s.created_by WHERE s.user_id = ? ORDER BY s.created_at, s.id",
        )?;
        let mut rows = all.query([account])?;
        let mut shown = Vec::new();
        while let Some(row) = rows.next()? {
            shown.push(Self::read(row, everyone.now())?);
        }
        Ok(shown)
    }

    fn read(row: &Row<'_>, now: Time) -> Answer<Self> {
        let time = |at| Ok::<_, rusqlite::Error>(row.get::<_, Option<Text>>(at)?.map(|at| at.0));
        let created_by = row.get::<_, Option<String>>(8)?.map(|handle| Ok::<_, rusqlite::Error>(Named { handle, name: row.get(9)? })).transpose()?;
        let did = |at| {
            let (version, commit, message) = (row.get(13)?, row.get(15)?, row.get(16)?);
            Ok::<_, rusqlite::Error>(Last { at, did: Did { kind: row.get(11)?, name: row.get(12)?, version, outcome: row.get(14)?, commit, message } })
        };
        Ok(Self {
            id: row.get(0)?,
            name: row.get(1)?,
            widgets: names(&row.get::<_, String>(2)?)?,
            sites: names(&row.get::<_, String>(3)?)?,
            place: row.get(4)?,
            ends: row.get(5)?,
            ended: time(6)?.is_some_and(|ends| ends <= now),
            created_at: row.get::<_, Text>(7)?.0,
            created_by,
            last: time(10)?.map(did).transpose()?,
        })
    }
}

/// A source as somebody wants it.
pub(super) struct NewSource {
    pub name: TileName,
    pub tiles: Vec<TileName>,
    pub sites: Vec<TileName>,
    pub places: bool,
    pub ends: Option<String>,
}

impl NewSource {
    /// Makes it, with its token, which is shown once and kept nowhere.
    pub fn make(self, everyone: &Everyone<'_>, account: &str, by: Option<&str>) -> Answer<(Shown, String)> {
        let ends_at = match &self.ends {
            Some(day) => Some(
                end_of(everyone, account, day)?
                    .filter(|at| *at > everyone.now())
                    .ok_or_else(|| Refusal::invalid("invalid_end", "ends is a day that is still to come, YYYY-MM-DD, or null"))?,
            ),
            None => None,
        };
        let there = Shown::all(everyone, account)?;
        if there.len() >= MOST {
            return Err(Refusal::conflict("too_many_sources", format!("an account has at most {MOST} sources")));
        }
        if there.iter().any(|source| source.name == *self.name) {
            return Err(Refusal::conflict("source_exists", format!("there is a source \"{}\" already: end it first, or choose another name", self.name)));
        }
        let (id, token) = (format!("ps_{}", random::<9>()), format!("{TOKEN}{}", random_secret()));
        let (tiles, sites) = (serde_json::to_string(&self.tiles)?, serde_json::to_string(&self.sites)?);
        let mut make = everyone.db().prepare_cached(
            "INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, ends, ends_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?;
        make.execute(params![id, account, &*self.name, hash(&token), tiles, sites, self.places, self.ends, ends_at.map(Text), Text(everyone.now()), by])?;
        let made = Shown::all(everyone, account)?.into_iter().find(|source| source.id == id);
        Ok((made.ok_or_else(|| Refusal::impossible("a source that was made is not there"))?, token))
    }
}

/// When a day is over where the account is.
fn end_of(everyone: &Everyone<'_>, account: &str, day: &str) -> Answer<Option<Time>> {
    let zone = Zone::named(&everyone.timezone(account)?).unwrap_or_else(Zone::utc);
    Ok(clock::day(day).map(|day| Time(zone.midnight(clock::days_after(day, 1)))))
}

/// Ends a source, whose token is unknown from then on. What it published stays. Whether there was one.
pub(super) fn end(everyone: &Everyone<'_>, account: &str, id: &str) -> Answer<bool> {
    Ok(everyone.db().prepare_cached("DELETE FROM publish_sources WHERE id = ? AND user_id = ?")?.execute([id, account])? > 0)
}
