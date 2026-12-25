//! Tiles that people on other servers share with people here, and the copies they are shown from.

use rusqlite::{OptionalExtension as _, Row};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::accounts::Account;
use crate::given::titles;
use crate::keys::Random;
use crate::name::ServerName;
use crate::words::{Data, Have, Page, Person, Tile, TileNamed, Titles};
use crate::{DAY, END_TOLD, Error, HOUR, MINUTE, Millis, News, No, OFFER_STANDS, Part, RECORD_KEPT, Reason, Result, Servers, State};

/// How long a copy is shown without a word from the owner's server. A server that is gone for good takes its tiles along.
const COPY_SHOWN: Millis = 7 * DAY;
/// A copy that is looked at is asked for again after this, in case word of a change got lost.
const COPY_COUNTS_FOR: Millis = MINUTE;
/// Offers from everywhere that wait for one person's answer.
const OFFERS_PER_PERSON: u32 = 20;

/// A tile from another server, as the person it is shared with sees it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Received {
    pub server: ServerName,
    pub share: Random,
    /// The id of the account it is shared with.
    pub person: String,
    pub owner: Person,
    pub widget: String,
    pub titles: Titles,
    pub state: State,
    pub why: Option<Reason>,
    pub offered_at: Millis,
    pub answered_at: Option<Millis>,
    pub ended_at: Option<Millis>,
    /// What can be shown of it now. Nothing before the first copy came, while its owner's server says that
    /// it cannot be read, and after days without a word from there.
    pub copy: Option<Copy>,
}

/// A copy without its page and data, which are asked for one by one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    /// JSON, as the other server wrote it: to be checked like any manifest before it is used.
    pub manifest: String,
    pub page: String,
    pub data: Option<String>,
    pub read_at: Millis,
}

/// Every received share with what its copy says of itself. A copy that was last confirmed before `?1` is not shown.
const RECEIVED: &str = "SELECT r.*, c.manifest, c.page_version, c.data_version FROM received r
  LEFT JOIN copies c ON c.server = r.server AND c.share = r.share AND r.paused = 0 AND r.read_at > ?1";

impl Received {
    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        let manifest: Option<String> = row.get("manifest")?;
        Ok(Self {
            server: row.get("server")?,
            share: row.get("share")?,
            person: row.get("person")?,
            owner: Person { id: row.get("owner")?, handle: row.get("owner_handle")?, name: row.get("owner_name")? },
            widget: row.get("widget")?,
            titles: titles(row)?,
            state: row.get("state")?,
            why: row.get("why")?,
            offered_at: row.get("offered_at")?,
            answered_at: row.get("answered_at")?,
            ended_at: row.get("ended_at")?,
            copy: manifest
                .map(|manifest| Ok::<_, rusqlite::Error>(Copy { manifest, page: row.get("page_version")?, data: row.get("data_version")?, read_at: row.get("read_at")? }))
                .transpose()?,
        })
    }
}

impl Servers {
    pub(crate) fn received_share(&self, server: &ServerName, share: &Random) -> Result<Option<Received>> {
        let mut found = self.db.prepare_cached(&format!("{RECEIVED} WHERE r.server = ?2 AND r.share = ?3"))?;
        Ok(found.query_row((self.now() - COPY_SHOWN, server, share), Received::of).optional()?)
    }

    /// Everything that people on other servers share, shared or offer to somebody here, the newest first.
    pub fn received(&self, person: &str) -> Result<Vec<Received>> {
        let mut found = self.db.prepare_cached(&format!("{RECEIVED} WHERE r.person = ?2 AND r.forgotten = 0 ORDER BY r.offered_at DESC, r.share"))?;
        Ok(found.query_map((self.now() - COPY_SHOWN, person), Received::of)?.collect::<rusqlite::Result<_>>()?)
    }

    /// The tile `@handle@server/widget` on somebody's board, if they took it and still have it. Looking at
    /// it is what has a newer copy fetched.
    pub fn look(&mut self, person: &str, server: &ServerName, handle: &str, widget: &str) -> Result<Option<Received>> {
        let now = self.now();
        let mut found = self.db.prepare_cached(&format!(
            "{RECEIVED} WHERE r.person = ?2 AND r.server = ?3 AND r.owner_handle = ?4 AND r.widget = ?5 AND r.state = 'accepted' ORDER BY r.answered_at DESC LIMIT 1"
        ))?;
        let row = |row: &Row<'_>| Ok((Received::of(row)?, row.get::<_, bool>("stale")?, row.get::<_, Option<Millis>>("read_at")?));
        let Some((received, stale, read_at)) = found.query_row((now - COPY_SHOWN, person, server, handle, widget), row).optional()? else { return Ok(None) };
        drop(found);
        let is_old = || !read_at.is_some_and(|at| (at..at + COPY_COUNTS_FOR).contains(&now));
        // What changes after it was asked for marks it anew.
        if stale || (is_old() && !self.is_reading(server, &received.share)) {
            self.wanted.insert((server.clone(), received.share));
            self.try_soon(server);
        }
        Ok(Some(received))
    }

    /// The page of a tile that can be shown now.
    pub fn page(&self, person: &str, server: &ServerName, share: &Random) -> Result<Option<Page>> {
        self.of_copy(person, server, share, "page_version, page", |row| Ok(Page { version: row.get(0)?, html: row.get(1)? }))
    }

    /// The data of a tile that can be shown now.
    pub fn data(&self, person: &str, server: &ServerName, share: &Random) -> Result<Option<Data>> {
        let data = |row: &Row<'_>| Ok(Data { version: row.get(0)?, at: row.get(1)?, value: RawValue::from_string(row.get(2)?).map_err(|_| rusqlite::Error::InvalidQuery)? });
        self.of_copy(person, server, share, "data_version, data_at, data", data)
    }

    fn of_copy<T>(&self, person: &str, server: &ServerName, share: &Random, what: &str, read: impl FnOnce(&Row<'_>) -> rusqlite::Result<T>) -> Result<Option<T>> {
        let sql = format!(
            "SELECT {what} FROM copies JOIN received r USING (server, share)
             WHERE server = ?1 AND share = ?2 AND person = ?3 AND state = 'accepted' AND paused = 0 AND read_at > ?4 AND data IS NOT NULL"
        );
        Ok(self.db.prepare_cached(&sql)?.query_row((server, share, person, self.now() - COPY_SHOWN), read).optional()?)
    }

    /// The person takes an offer. `person` is how their account stands now.
    pub fn accept(&mut self, person: &Account, server: &ServerName, share: &Random) -> Result<Received> {
        let now = self.now();
        let change = self.db.transaction()?;
        let taken = change
            .prepare_cached(
                "UPDATE received SET state = 'accepted', person_handle = ?4, person_name = ?5, answered_at = ?6, owes = 'accept', owed_at = ?6
                 WHERE server = ?1 AND share = ?2 AND person = ?3 AND state = 'offered' RETURNING owner, owner_handle, widget",
            )?
            .query_row((server, share, &person.id, &person.handle, &person.name, now), |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)))
            .optional()?;
        let Some((owner, handle, widget)) = taken else { return Err(Error::No(No::Gone)) };
        // One address on a board is one tile.
        change.execute(
            "UPDATE received SET state = 'ended', why = 'replaced', ended_at = ?1, owes = 'end', owed_at = ?1
             WHERE server = ?2 AND share <> ?3 AND person = ?4 AND widget = ?5 AND (owner = ?6 OR owner_handle = ?7) AND state = 'accepted'",
            (now, server, share, &person.id, widget, owner, handle),
        )?;
        change.commit()?;
        self.wanted.insert((server.clone(), *share));
        Ok(self.received_share(server, share)?.expect("what was just written"))
    }

    /// The person declines an offer, or gives a tile back that they took.
    pub fn leave(&mut self, person: &str, server: &ServerName, share: &Random) -> Result<Received> {
        self.db.execute(
            "UPDATE received SET why = CASE state WHEN 'offered' THEN 'declined' ELSE 'left' END, state = 'ended', ended_at = ?4, owes = 'end', owed_at = ?4
             WHERE server = ?1 AND share = ?2 AND person = ?3 AND state <> 'ended'",
            (server, share, person, self.now()),
        )?;
        self.received_share(server, share)?.filter(|received| received.person == person).ok_or(Error::No(No::Gone))
    }

    // --- what the other server says ---------------------------------------------------------------

    pub(crate) fn knows_offer(&self, server: &ServerName, share: &Random) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM received WHERE server = ?1 AND share = ?2")?.exists((server, share))?)
    }

    /// Keeps an offer for somebody here, unless too many wait for them. The other server is not told which.
    pub(crate) fn offered(&mut self, server: &ServerName, share: &Random, from: &Person, tile: &TileNamed, person: (&str, &str), most: u32) -> Result<Vec<News>> {
        let now = self.now();
        let (theirs, all) =
            self.db.query_row("SELECT coalesce(sum(server = ?2), 0), count(*) FROM received WHERE person = ?1 AND state = 'offered'", (person.0, server), |row| {
                Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?))
            })?;
        if theirs >= most || all >= OFFERS_PER_PERSON {
            return Ok(Vec::new());
        }
        let titles = serde_json::to_string(&tile.titles).expect("titles are JSON");
        self.db.execute(
            "INSERT INTO received (server, share, person, person_handle, owner, owner_handle, owner_name, widget, titles, state, offered_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'offered', ?10) ON CONFLICT DO NOTHING",
            (server, share, person.0, person.1, &from.id, &from.handle, &from.name, &tile.name, titles, now),
        )?;
        Ok(self.received_share(server, share)?.map(|share| News::Offered { share }).into_iter().collect())
    }

    /// The owner's server has something newer. Nothing is fetched before somebody looks.
    pub(crate) fn outdated(&mut self, server: &ServerName, share: &Random) -> Result<Option<Vec<News>>> {
        self.db.prepare_cached("UPDATE received SET stale = 1 WHERE server = ?1 AND share = ?2 AND state = 'accepted'")?.execute((server, share))?;
        Ok(match self.received_share(server, share)? {
            Some(share) if share.state == State::Accepted => Some(vec![News::Outdated { share }]),
            Some(share) if share.state == State::Offered => Some(Vec::new()),
            _ => None,
        })
    }

    /// The share is over as its owner's server says. Nobody has to be told.
    pub(crate) fn received_ends(&mut self, server: &ServerName, share: &Random, why: Reason) -> Result<Vec<News>> {
        let ended = self
            .db
            .prepare_cached("UPDATE received SET state = 'ended', why = ?3, ended_at = ?4, owes = NULL, owed_at = NULL WHERE server = ?1 AND share = ?2 AND state <> 'ended'")?
            .execute((server, share, why, self.now()))?;
        let share = if ended > 0 { self.received_share(server, share)? } else { None };
        Ok(share.map(|share| News::Ended { share }).into_iter().collect())
    }

    /// Which versions the copy has. Asking takes the mark off that there is something newer: what changes from here on sets it again.
    pub(crate) fn have(&mut self, server: &ServerName, share: &Random) -> Result<Option<Have>> {
        let asked = self.db.prepare_cached("UPDATE received SET stale = 0 WHERE server = ?1 AND share = ?2 AND state = 'accepted'")?.execute((server, share))?;
        if asked == 0 {
            return Ok(None);
        }
        let mut found = self.db.prepare_cached("SELECT page_version, data_version FROM copies WHERE server = ?1 AND share = ?2")?;
        Ok(Some(found.query_row((server, share), |row| Ok(Have { page: row.get(0)?, data: row.get(1)? })).optional()?.unwrap_or_default()))
    }

    /// Nothing came of asking: the next look asks again.
    pub(crate) fn not_read(&mut self, server: &ServerName, share: &Random, paused: bool) -> Result<Vec<News>> {
        let before = self
            .db
            .prepare_cached("SELECT paused FROM received WHERE server = ?1 AND share = ?2 AND state = 'accepted'")?
            .query_row((server, share), |row| row.get::<_, bool>(0))
            .optional()?;
        self.db.prepare_cached("UPDATE received SET stale = 1, paused = max(paused, ?3) WHERE server = ?1 AND share = ?2")?.execute((server, share, paused))?;
        let news = if paused && before == Some(false) { self.received_share(server, share)? } else { None };
        Ok(news.map(|share| News::Changed { share, parts: vec![Part::Tile] }).into_iter().collect())
    }

    /// Keeps what a read brought. Nothing when it does not fit what is held: the versions it was answered for are no longer there.
    pub(crate) fn keep(&mut self, server: &ServerName, share: &Random, tile: Tile) -> Result<Option<Vec<News>>> {
        let now = self.now();
        let change = self.db.transaction()?;
        let was = change
            .prepare_cached("SELECT paused, read_at FROM received WHERE server = ?1 AND share = ?2 AND state = 'accepted'")?
            .query_row((server, share), |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<Millis>>(1)?)))
            .optional()?;
        let Some((paused, read_at)) = was else { return Ok(Some(Vec::new())) };
        let manifest = tile.manifest.get();
        let shown = !paused && read_at.is_some_and(|at| at > now - COPY_SHOWN);
        if let Some(page) = &tile.page {
            change.execute(
                "INSERT INTO copies (server, share, manifest, page_version, page) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT DO UPDATE SET page_version = excluded.page_version, page = excluded.page",
                (server, share, manifest, &page.version, &page.html),
            )?;
        }
        let other = change.execute("UPDATE copies SET manifest = ?3 WHERE server = ?1 AND share = ?2 AND manifest <> ?3", (server, share, manifest))? > 0;
        if let Some(data) = &tile.data {
            change.execute(
                "UPDATE copies SET data_version = ?3, data_at = ?4, data = ?5 WHERE server = ?1 AND share = ?2",
                (server, share, &data.version, &data.at, data.value.get()),
            )?;
        }
        if !change.prepare_cached("SELECT 1 FROM copies WHERE server = ?1 AND share = ?2 AND data IS NOT NULL")?.exists((server, share))? {
            return Ok(None);
        }
        change.execute(
            "UPDATE received SET read_at = ?3, paused = 0, owner_handle = ?4, owner_name = ?5 WHERE server = ?1 AND share = ?2",
            (server, share, now, &tile.from.handle, &tile.from.name),
        )?;
        change.commit()?;
        let parts = [(Part::Page, tile.page.is_some()), (Part::Data, tile.data.is_some()), (Part::Tile, other || !shown)];
        let parts: Vec<Part> = parts.into_iter().filter(|(_, new)| *new).map(|(part, _)| part).collect();
        let share = if parts.is_empty() { None } else { self.received_share(server, share)? };
        Ok(Some(share.map(|share| News::Changed { share, parts }).into_iter().collect()))
    }

    pub(crate) fn expire_received(&mut self, now: Millis) -> Result<Vec<News>> {
        self.db.execute("DELETE FROM received WHERE state = 'ended' AND ended_at < ?1", [now - RECORD_KEPT])?;
        self.db.execute("UPDATE received SET owes = NULL, owed_at = NULL WHERE owes = 'end' AND ended_at < ?1", [now - END_TOLD])?;
        self.db.execute("DELETE FROM received WHERE forgotten = 1 AND owes IS NULL", [])?;
        // The owner's server ends it at the same age, and an hour's difference between the two is no harm.
        let ended: Vec<(ServerName, Random)> = self
            .db
            .prepare("UPDATE received SET state = 'ended', why = 'expired', ended_at = ?1 WHERE state = 'offered' AND offered_at < ?2 RETURNING server, share")?
            .query_map((now, now - OFFER_STANDS - HOUR), |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        ended.iter().filter_map(|(server, share)| self.received_share(server, share).transpose()).map(|share| share.map(|share| News::Ended { share })).collect()
    }
}
