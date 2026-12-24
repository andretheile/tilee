use std::collections::{BTreeMap, HashSet};

use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;

use super::lists::List;
use super::log::Said;
use super::{Access, PERSONS, Share};
use crate::directory::Everyone;
use crate::directory::people::Known;
use crate::error::Result;
use crate::time::Text;

/// Whom a tile is shared with.
#[derive(Debug, Default, Serialize)]
pub struct Audience {
    pub lists: Vec<ListShare>,
    /// Those it is shared with one by one.
    pub persons: Vec<PersonShare>,
    /// Everyone on this server.
    pub everyone: Option<Access>,
    /// It is on its owner's page, which others see while the page is on.
    pub page: bool,
    pub link: Option<Link>,
}

impl Audience {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.lists.is_empty() && self.persons.is_empty() && self.everyone.is_none() && !self.page && self.link.is_none()
    }
}

#[derive(Debug, Serialize)]
pub struct ListShare {
    #[serde(flatten)]
    pub list: List,
    pub access: Access,
}

#[derive(Debug, Serialize)]
pub struct PersonShare {
    #[serde(flatten)]
    pub person: Known,
    pub access: Access,
}

/// A public link, which shows a tile to whoever has it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub owner: String,
    pub tile: String,
    pub token: String,
    /// The SHA-256 of the token.
    pub hash: String,
    pub created_at: String,
}

impl Link {
    /// From the columns `owner_id`, `widget`, `token`, `hash` and `created_at`.
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self { owner: row.get(0)?, tile: row.get(1)?, token: row.get(2)?, hash: row.get(3)?, created_at: row.get(4)? })
    }
}

/// What became of a change of whom a tile is shared with. Whatever is refused changes nothing.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Shared {
    Done,
    /// The owner has no such list.
    NoList,
    /// There is no account with this id.
    NoPerson(String),
    /// It is the owner's own tile.
    Own,
    /// It would be shared with more people one by one than it may.
    TooMany,
}

/// The widget and the rest of each row that is a share of this owner's, of one tile or of all.
const LISTS_OF: &str = "SELECT a.widget, l.id, l.name, a.access FROM audience_lists a JOIN lists l ON l.id = a.list_id WHERE a.owner_id = ?1";
const PERSONS_OF: &str = "SELECT s.widget, u.id, u.handle, u.name, s.access FROM person_shares s JOIN users u ON u.id = s.person_id WHERE s.owner_id = ?1";

impl Everyone<'_> {
    /// Whom a tile is shared with.
    pub fn audience(&self, owner: &str, tile: &str) -> Result<Audience> {
        Ok(self.audiences_of(owner, Some(tile))?.remove(tile).unwrap_or_default())
    }

    /// That of each of the owner's tiles that is shared.
    pub fn audiences(&self, owner: &str) -> Result<BTreeMap<String, Audience>> {
        self.audiences_of(owner, None)
    }

    fn audiences_of(&self, owner: &str, tile: Option<&str>) -> Result<BTreeMap<String, Audience>> {
        let mut found: BTreeMap<String, Audience> = BTreeMap::new();
        let mut each = |sql: &str, column: &str, order: &str, add: fn(&mut Audience, &Row<'_>) -> rusqlite::Result<()>| -> Result<()> {
            let one = if tile.is_some() { format!(" AND {column} = ?2") } else { String::new() };
            let mut shares = self.db.prepare_cached(&format!("{sql}{one}{order}"))?;
            let mut rows = match tile {
                Some(tile) => shares.query([owner, tile])?,
                None => shares.query([owner])?,
            };
            while let Some(row) = rows.next()? {
                add(found.entry(row.get(0)?).or_default(), row)?;
            }
            Ok(())
        };
        each(LISTS_OF, "a.widget", " ORDER BY l.name COLLATE NOCASE, l.id", |audience, row| {
            audience.lists.push(ListShare { list: List { id: row.get(1)?, name: row.get(2)? }, access: row.get(3)? });
            Ok(())
        })?;
        each(PERSONS_OF, "s.widget", " ORDER BY u.name COLLATE NOCASE, u.handle", |audience, row| {
            audience.persons.push(PersonShare { person: Known::read(row, 1)?, access: row.get(4)? });
            Ok(())
        })?;
        each("SELECT widget, access FROM instance_shares WHERE owner_id = ?1", "widget", "", |audience, row| {
            audience.everyone = row.get(1)?;
            Ok(())
        })?;
        if self.settings.pages {
            each("SELECT widget FROM page_shares WHERE owner_id = ?1", "widget", "", |audience, _| {
                audience.page = true;
                Ok(())
            })?;
        }
        each("SELECT widget, owner_id, widget, token, hash, created_at FROM public_links WHERE owner_id = ?1", "widget", "", |audience, row| {
            audience.link = Some(Link { owner: row.get(1)?, tile: row.get(2)?, token: row.get(3)?, hash: row.get(4)?, created_at: row.get(5)? });
            Ok(())
        })?;
        Ok(found)
    }

    /// Whom a tile is shared with besides single persons, in the place of what it was; the place on the owner's page stays
    /// where `page` is `None`.
    pub fn set_audience(&self, owner: &str, tile: &str, lists: &[Share], everyone: Option<Access>, page: Option<bool>) -> Result<Shared> {
        self.change(|| {
            if let Some(refused) = self.not_the_owners(owner, lists)? {
                return Ok(refused);
            }
            let before = self.audience(owner, tile)?;
            for ListShare { list, .. } in &before.lists {
                if !lists.iter().any(|share| share.id == list.id) {
                    self.db.prepare_cached("DELETE FROM audience_lists WHERE owner_id = ? AND widget = ? AND list_id = ?")?.execute([owner, tile, &list.id])?;
                    self.note(owner, tile, &Said::list("share.list_stopped", &list.name))?;
                }
            }
            for share in lists {
                self.share_with_list(owner, tile, share)?;
            }
            match everyone {
                Some(access) => self.share_with_everyone(owner, tile, access)?,
                None if before.everyone.is_some() => {
                    self.db.prepare_cached("DELETE FROM instance_shares WHERE owner_id = ? AND widget = ?")?.execute([owner, tile])?;
                    self.note(owner, tile, &Said::code("share.instance_stopped"))?;
                }
                None => (),
            }
            if let Some(on) = page {
                let (sql, code) = if on {
                    ("INSERT OR IGNORE INTO page_shares (owner_id, widget) VALUES (?, ?)", "share.page_on")
                } else {
                    ("DELETE FROM page_shares WHERE owner_id = ? AND widget = ?", "share.page_off")
                };
                if self.db.prepare_cached(sql)?.execute([owner, tile])? > 0 {
                    self.note(owner, tile, &Said::code(code))?;
                }
            }
            Ok(Shared::Done)
        })
    }

    /// Shares each of these tiles with these as well, all at one moment, or none of them.
    pub fn share_many(&self, owner: &str, tiles: &[String], lists: &[Share], persons: &[Share], everyone: Option<Access>) -> Result<Shared> {
        self.change(|| {
            if let Some(refused) = self.not_the_owners(owner, lists)? {
                return Ok(refused);
            }
            for person in persons {
                if let Some(refused) = self.cannot_share_with(owner, &person.id)? {
                    return Ok(refused);
                }
            }
            for tile in tiles {
                let mut all: HashSet<String> = self.column("SELECT person_id FROM person_shares WHERE owner_id = ? AND widget = ?", [owner, tile])?.into_iter().collect();
                all.extend(persons.iter().map(|person| person.id.clone()));
                if all.len() > PERSONS {
                    return Ok(Shared::TooMany);
                }
            }
            for tile in tiles {
                for person in persons {
                    self.share_with(owner, tile, &person.id, person.access)?;
                }
                for list in lists {
                    self.share_with_list(owner, tile, list)?;
                }
                if let Some(access) = everyone {
                    self.share_with_everyone(owner, tile, access)?;
                }
            }
            Ok(Shared::Done)
        })
    }

    /// Shares a tile with one person, or changes what they may do there.
    pub fn share_person(&self, owner: &str, tile: &str, person: &str, access: Access) -> Result<Shared> {
        self.change(|| {
            if let Some(refused) = self.cannot_share_with(owner, person)? {
                return Ok(refused);
            }
            let others = self.column("SELECT person_id FROM person_shares WHERE owner_id = ? AND widget = ? AND person_id <> ?", [owner, tile, person])?;
            if others.len() >= PERSONS {
                return Ok(Shared::TooMany);
            }
            self.share_with(owner, tile, person, access)?;
            Ok(Shared::Done)
        })
    }

    fn not_the_owners(&self, owner: &str, lists: &[Share]) -> Result<Option<Shared>> {
        for share in lists {
            if self.list(owner, &share.id)?.is_none() {
                return Ok(Some(Shared::NoList));
            }
        }
        Ok(None)
    }

    fn cannot_share_with(&self, owner: &str, person: &str) -> Result<Option<Shared>> {
        Ok(if !self.is_there(person)? {
            Some(Shared::NoPerson(person.to_owned()))
        } else if person == owner {
            Some(Shared::Own)
        } else {
            None
        })
    }

    fn share_with_list(&self, owner: &str, tile: &str, Share { id, access }: &Share) -> Result<()> {
        let now: Option<Access> = self
            .db
            .prepare_cached("SELECT access FROM audience_lists WHERE owner_id = ? AND widget = ? AND list_id = ?")?
            .query_one([owner, tile, id], |row| row.get(0))
            .optional()?;
        let code = match (now, access) {
            (Some(now), access) if now == *access => return Ok(()),
            (None, Access::View) => "share.list_shared",
            (None, Access::Edit) => "share.list_shared_edit",
            (Some(_), Access::View) => "share.list_now_view",
            (Some(_), Access::Edit) => "share.list_now_edit",
        };
        let mut share = self.db.prepare_cached(
            "INSERT INTO audience_lists (owner_id, widget, list_id, access, shared_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET access = excluded.access",
        )?;
        share.execute(params![owner, tile, id, access, Text(self.now)])?;
        let name: String = self.db.prepare_cached("SELECT name FROM lists WHERE id = ?")?.query_one([id], |row| row.get(0))?;
        self.note(owner, tile, &Said::list(code, &name))
    }

    fn share_with(&self, owner: &str, tile: &str, person: &str, access: Access) -> Result<()> {
        let now: Option<Access> = self
            .db
            .prepare_cached("SELECT access FROM person_shares WHERE owner_id = ? AND widget = ? AND person_id = ?")?
            .query_one([owner, tile, person], |row| row.get(0))
            .optional()?;
        let code = match (now, access) {
            (Some(now), access) if now == access => return Ok(()),
            (None, Access::View) => "share.person_shared",
            (None, Access::Edit) => "share.person_shared_edit",
            (Some(_), Access::View) => "share.person_now_view",
            (Some(_), Access::Edit) => "share.person_now_edit",
        };
        let mut share = self.db.prepare_cached(
            "INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET access = excluded.access",
        )?;
        share.execute(params![owner, tile, person, access, Text(self.now)])?;
        self.note(owner, tile, &self.said_of(code, person)?)
    }

    fn share_with_everyone(&self, owner: &str, tile: &str, access: Access) -> Result<()> {
        let now: Option<Access> =
            self.db.prepare_cached("SELECT access FROM instance_shares WHERE owner_id = ? AND widget = ?")?.query_one([owner, tile], |row| row.get(0)).optional()?;
        let code = match (now, access) {
            (Some(now), access) if now == access => return Ok(()),
            (None, Access::View) => "share.instance_shared",
            (None, Access::Edit) => "share.instance_shared_edit",
            (Some(_), Access::View) => "share.instance_now_view",
            (Some(_), Access::Edit) => "share.instance_now_edit",
        };
        let mut share =
            self.db.prepare_cached("INSERT INTO instance_shares (owner_id, widget, access, shared_at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET access = excluded.access")?;
        share.execute(params![owner, tile, access, Text(self.now)])?;
        self.note(owner, tile, &Said::code(code))
    }

    /// Ends that a tile is shared with this person alone; false when it was not. A list they are on still shows it to them.
    pub fn stop_person(&self, owner: &str, tile: &str, person: &str) -> Result<bool> {
        self.change(|| {
            let stopped = self.db.prepare_cached("DELETE FROM person_shares WHERE owner_id = ? AND widget = ? AND person_id = ?")?.execute([owner, tile, person])? > 0;
            if stopped {
                self.note(owner, tile, &self.said_of("share.person_stopped", person)?)?;
            }
            Ok(stopped)
        })
    }

    /// This person no longer wants what the owner shares with them alone. Answers with the tiles that this ended for.
    pub fn leave(&self, person: &str, owner: &str) -> Result<Vec<String>> {
        self.change(|| {
            let tiles = self.person_tiles(owner, person)?;
            self.db.prepare_cached("DELETE FROM person_shares WHERE owner_id = ? AND person_id = ?")?.execute([owner, person])?;
            for tile in &tiles {
                self.note(owner, tile, &self.said_of("share.person_left", person)?)?;
            }
            Ok(tiles)
        })
    }

    /// The tiles the owner shares with this person alone.
    pub fn person_tiles(&self, owner: &str, person: &str) -> Result<Vec<String>> {
        self.column("SELECT widget FROM person_shares WHERE owner_id = ? AND person_id = ? ORDER BY widget", [owner, person])
    }

    /// Who shares a tile with this person alone.
    pub fn person_owners(&self, person: &str) -> Result<Vec<Known>> {
        let mut owners = self.db.prepare_cached(
            "SELECT DISTINCT u.id, u.handle, u.name FROM person_shares s JOIN users u ON u.id = s.owner_id WHERE s.person_id = ? ORDER BY u.name COLLATE NOCASE, u.handle",
        )?;
        let owners = owners.query_map([person], |row| Known::read(row, 0))?;
        Ok(owners.collect::<rusqlite::Result<_>>()?)
    }

    /// Ends all sharing of a tile, and answers with whom it was shared with, or `None`. A place on the owner's page goes
    /// too where this server has no pages now, for a later tile of that name. The log says why: `reason` is the code of a
    /// sentence of the hub's.
    pub fn end_audience(&self, owner: &str, tile: &str, reason: &str) -> Result<Option<Audience>> {
        self.change(|| {
            let before = self.audience(owner, tile)?;
            let mut ended = 0;
            for table in ["audience_lists", "person_shares", "instance_shares", "page_shares", "public_links"] {
                ended += self.db.prepare_cached(&format!("DELETE FROM {table} WHERE owner_id = ? AND widget = ?"))?.execute([owner, tile])?;
            }
            if ended > 0 {
                self.note(owner, tile, &Said::code(reason))?;
            }
            Ok((!before.is_empty()).then_some(before))
        })
    }

    /// Takes the owner's tiles off their page except these, for a `reason` as in [`Self::end_audience`].
    pub fn keep_on_page(&self, owner: &str, tiles: &[String], reason: &str) -> Result<()> {
        self.change(|| {
            for tile in self.column("SELECT widget FROM page_shares WHERE owner_id = ?", [owner])? {
                if !tiles.contains(&tile) {
                    self.db.prepare_cached("DELETE FROM page_shares WHERE owner_id = ? AND widget = ?")?.execute([owner, &tile])?;
                    self.note(owner, &tile, &Said::code(reason))?;
                }
            }
            Ok(())
        })
    }

    /// Makes a public link for a tile, in the place of the one it had, which is the answer. It is kept with its token, for
    /// the owner to copy again.
    pub fn create_link(&self, owner: &str, tile: &str, token: &str, hash: &str) -> Result<Option<Link>> {
        self.change(|| {
            let replaced = self.link_of(owner, tile)?;
            let mut link = self.db.prepare_cached(
                "INSERT INTO public_links (owner_id, widget, token, hash, created_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (owner_id, widget) DO UPDATE SET token = excluded.token, hash = excluded.hash, created_at = excluded.created_at",
            )?;
            link.execute(params![owner, tile, token, hash, Text(self.now)])?;
            self.note(owner, tile, &Said::code(if replaced.is_some() { "share.link_replaced" } else { "share.link_created" }))?;
            Ok(replaced)
        })
    }

    /// Ends the public link of a tile, and answers with it.
    pub fn revoke_link(&self, owner: &str, tile: &str) -> Result<Option<Link>> {
        self.change(|| {
            let revoked = self.link_of(owner, tile)?;
            if revoked.is_some() {
                self.db.prepare_cached("DELETE FROM public_links WHERE owner_id = ? AND widget = ?")?.execute([owner, tile])?;
                self.note(owner, tile, &Said::code("share.link_revoked"))?;
            }
            Ok(revoked)
        })
    }

    fn link_of(&self, owner: &str, tile: &str) -> Result<Option<Link>> {
        let mut link = self.db.prepare_cached("SELECT owner_id, widget, token, hash, created_at FROM public_links WHERE owner_id = ? AND widget = ?")?;
        Ok(link.query_one([owner, tile], Link::read).optional()?)
    }

    /// The link whose token has this SHA-256.
    pub fn link(&self, hash: &str) -> Result<Option<Link>> {
        let mut link = self.db.prepare_cached("SELECT owner_id, widget, token, hash, created_at FROM public_links WHERE hash = ?")?;
        Ok(link.query_one([hash], Link::read).optional()?)
    }
}
