//! Tiles that people here share with people on other servers. This side decides at every read.

use rusqlite::{OptionalExtension as _, Params, Row};
use serde::Serialize;

use crate::accounts::Account;
use crate::keys::Random;
use crate::name::ServerName;
use crate::words::{Person, Titles, Why};
use crate::{END_TOLD, Error, Millis, News, No, OFFER_STANDS, RECORD_KEPT, Reason, Result, Servers, State};

/// A tile shared with one person on another server, as its owner sees it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Given {
    pub share: Random,
    /// The id of the account whose tile it is.
    pub owner: String,
    pub widget: String,
    pub titles: Titles,
    pub server: ServerName,
    pub handle: String,
    /// What the other person calls themselves, once they took it.
    pub name: Option<String>,
    pub state: State,
    pub why: Option<Reason>,
    pub offered_at: Millis,
    pub answered_at: Option<Millis>,
    pub ended_at: Option<Millis>,
    /// The other server has yet to hear of the offer or of its end.
    pub on_its_way: bool,
}

pub(crate) struct NewShare {
    pub owner: Account,
    pub widget: String,
    pub titles: Titles,
    pub handle: String,
    pub server: ServerName,
}

impl Given {
    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            share: row.get("share")?,
            owner: row.get("owner")?,
            widget: row.get("widget")?,
            titles: titles(row)?,
            server: row.get("server")?,
            handle: row.get("handle")?,
            name: row.get("name")?,
            state: row.get("state")?,
            why: row.get("why")?,
            offered_at: row.get("offered_at")?,
            answered_at: row.get("answered_at")?,
            ended_at: row.get("ended_at")?,
            on_its_way: row.get::<_, Option<String>>("owes")?.is_some_and(|owes| owes != "changed"),
        })
    }
}

pub(crate) fn titles(row: &Row<'_>) -> rusqlite::Result<Titles> {
    let text: String = row.get("titles")?;
    serde_json::from_str(&text).map_err(|error| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error)))
}

/// What ends a share that still stands, and has the other server told.
const END: &str = "UPDATE given SET state = 'ended', why = ?1, ended_at = ?2, owes = 'end', owed_at = ?2";

impl Servers {
    fn given_where<P: Params>(&self, rest: &str, values: P) -> Result<Vec<Given>> {
        let mut found = self.db.prepare_cached(&format!("SELECT * FROM given {rest}"))?;
        Ok(found.query_map(values, Given::of)?.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn given_share(&self, share: &Random) -> Result<Option<Given>> {
        Ok(self.db.prepare_cached("SELECT * FROM given WHERE share = ?1")?.query_row([share], Given::of).optional()?)
    }

    /// Everything somebody shares or shared with people on other servers, the newest first.
    pub fn given(&self, owner: &str) -> Result<Vec<Given>> {
        self.given_where("WHERE owner = ?1 AND forgotten = 0 ORDER BY offered_at DESC, share", [owner])
    }

    pub(crate) fn give(&mut self, new: NewShare) -> Result<Given> {
        let (share, now) = (Random::random(), self.now());
        let titles = serde_json::to_string(&new.titles).expect("titles are JSON");
        self.db.execute(
            "INSERT INTO given (share, owner, owner_handle, owner_name, widget, titles, server, handle, state, offered_at, owes, owed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'offered', ?9, 'offer', ?9)",
            (share, new.owner.id, new.owner.handle, new.owner.name, new.widget, titles, new.server, new.handle, now),
        )?;
        Ok(self.given_share(&share)?.expect("what was just written"))
    }

    /// The owner takes a share or an offer back. From here on nothing of it is given out.
    pub fn stop(&mut self, owner: &str, share: &Random) -> Result<Given> {
        self.db.execute(&format!("{END} WHERE share = ?3 AND owner = ?4 AND state <> 'ended'"), (Reason::Stopped, self.now(), share, owner))?;
        self.given_share(share)?.filter(|given| given.owner == owner).ok_or(Error::No(No::Gone))
    }

    /// The owner no longer has or publishes a tile. Gives back what ended with it.
    pub fn tile_gone(&mut self, owner: &str, widget: &str) -> Result<Vec<Given>> {
        let mut ended = self.db.prepare_cached(&format!("{END} WHERE owner = ?3 AND widget = ?4 AND state <> 'ended' RETURNING *"))?;
        Ok(ended.query_map((Reason::Tile, self.now(), owner, widget), Given::of)?.collect::<rusqlite::Result<_>>()?)
    }

    /// A tile's page or data changed. Says whether another server has to hear of it: one that was told
    /// and has not read since does not.
    pub fn tile_changed(&mut self, owner: &str, widget: &str) -> Result<bool> {
        let now = self.now();
        let told = self
            .db
            .prepare_cached("UPDATE given SET owes = 'changed', owed_at = ?3 WHERE owner = ?1 AND widget = ?2 AND state = 'accepted' AND told = 0 AND owes IS NULL")?
            .execute((owner, widget, now))?;
        Ok(told > 0)
    }

    // --- what the other server says ---------------------------------------------------------------

    /// The other person took the tile. Only the one it was offered to can, and what they are here from
    /// now on is the id that their server gave them, not their handle.
    pub(crate) fn taken(&mut self, from: &ServerName, share: &Random, person: &Person) -> Result<Option<Vec<News>>> {
        let taken = self
            .db
            .prepare_cached(
                "UPDATE given SET state = 'accepted', name = ?4, person = ?5, answered_at = ?6, owes = NULL, owed_at = NULL
                 WHERE share = ?1 AND server = ?2 AND handle = ?3 AND state = 'offered' RETURNING *",
            )?
            .query_row((share, from, &person.handle, &person.name, &person.id, self.now()), Given::of)
            .optional()?;
        if let Some(share) = taken {
            return Ok(Some(vec![News::Given { share }]));
        }
        // Said again, because the answer got lost.
        let again = "SELECT 1 FROM given WHERE share = ?1 AND server = ?2 AND person = ?3 AND state = 'accepted'";
        Ok(self.db.prepare_cached(again)?.exists((share, from, &person.id))?.then(Vec::new))
    }

    /// The other server reads: from here on it is told of the next change again. Gives back whose tile it is.
    pub(crate) fn reads(&mut self, from: &ServerName, share: &Random) -> Result<Option<(String, String)>> {
        let mut read = self.db.prepare_cached("UPDATE given SET told = 0 WHERE share = ?1 AND server = ?2 AND state = 'accepted' RETURNING owner, widget")?;
        Ok(read.query_row((share, from), |row| Ok((row.get(0)?, row.get(1)?))).optional()?)
    }

    /// The other side ended it, or cannot know it any more. Nobody has to be told.
    pub(crate) fn given_ends(&mut self, server: &ServerName, share: &Random, why: Why) -> Result<Vec<News>> {
        let mut ended = self.db.prepare_cached(
            "UPDATE given SET why = CASE state WHEN 'offered' THEN ?3 ELSE 'left' END, state = 'ended', ended_at = ?4, owes = NULL, owed_at = NULL
             WHERE share = ?1 AND server = ?2 AND state <> 'ended' RETURNING *",
        )?;
        let reason = if why == Why::Stopped { Reason::Refused } else { Reason::Declined };
        let news = ended.query_map((share, server, reason, self.now()), Given::of)?.map(|share| share.map(|share| News::Given { share }));
        Ok(news.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn expire_given(&mut self, now: Millis) -> Result<Vec<News>> {
        self.db.execute("DELETE FROM given WHERE state = 'ended' AND ended_at < ?1", [now - RECORD_KEPT])?;
        self.db.execute("UPDATE given SET owes = NULL, owed_at = NULL WHERE owes = 'end' AND ended_at < ?1", [now - END_TOLD])?;
        self.db.execute("DELETE FROM given WHERE forgotten = 1 AND owes IS NULL", [])?;
        let mut ended = self.db.prepare(&format!("{END} WHERE state = 'offered' AND offered_at < ?3 RETURNING *"))?;
        let news = ended.query_map((Reason::Expired, now, now - OFFER_STANDS), Given::of)?.map(|share| share.map(|share| News::Given { share }));
        Ok(news.collect::<rusqlite::Result<_>>()?)
    }
}
