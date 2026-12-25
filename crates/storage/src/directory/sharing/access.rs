use std::collections::BTreeSet;

use rusqlite::{OptionalExtension, params};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::Access;
use crate::directory::Everyone;
use crate::error::Result;
use crate::{Text, Time};

/// Who looks at somebody else's tile.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Visitor {
    /// An account that is signed in.
    User { id: String },
    /// Nobody who is signed in, on a page.
    Anonymous,
    /// Whoever the owner looks as: somebody signed in who is on these lists of the owner's, and nothing else.
    StandIn { lists: Vec<String> },
    /// Whoever has a public link, whose token has this SHA-256.
    Link { hash: String },
}

/// A way in which a tile is shared with a visitor.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "SharedWay")]
pub enum Way {
    /// With them alone.
    Person,
    List,
    /// With everyone on this server.
    Instance,
    /// On the owner's page.
    Page,
    /// With whoever has its public link.
    Link,
}

/// How a visitor may see a tile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Admission {
    pub via: Vec<Way>,
    pub access: Access,
    /// Whether they are told who changed it: not where only the page shows it to them.
    pub named: bool,
}

/// What sharing knows a visitor as, who is not the owner.
#[derive(Clone, Copy, PartialEq)]
enum Standing {
    Account,
    StandIn,
    Nobody,
}

/// What a tile is shared with whoever comes.
struct Open {
    everyone: Option<Access>,
    page: bool,
}

/// The rule itself. `person` and `list` are what the tile is shared with this visitor for by name.
fn admit(who: Standing, person: Option<Access>, list: Option<Access>, open: &Open) -> Option<Admission> {
    let everyone = open.everyone.filter(|_| who != Standing::Nobody);
    let ways = [(Way::Person, person.is_some()), (Way::List, list.is_some()), (Way::Instance, everyone.is_some()), (Way::Page, open.page)];
    let via: Vec<Way> = ways.into_iter().filter(|(_, is)| *is).map(|(way, _)| way).collect();
    // The strongest way in counts. Only an account that exists changes anything.
    let edits = who == Standing::Account && [person, list, everyone].contains(&Some(Access::Edit));
    let named = via.iter().any(|way| *way != Way::Page);
    (!via.is_empty()).then_some(Admission { via, access: if edits { Access::Edit } else { Access::View }, named })
}

/// Whom a tile is shared with, for what is to be told to them.
#[derive(Debug)]
pub struct Viewers {
    pub accounts: Vec<String>,
    /// Everyone who is signed in may see it too.
    pub everyone: bool,
}

#[derive(Debug)]
pub struct SharedTile {
    pub owner: String,
    pub tile: String,
}

/// The people that a tile is shared with by name, without its owner.
pub(super) const PEOPLE: &str = "
SELECT m.user_id FROM audience_lists a JOIN list_members m ON m.list_id = a.list_id WHERE a.owner_id = ?1 AND a.widget = ?2 AND m.user_id <> ?1
UNION SELECT person_id FROM person_shares WHERE owner_id = ?1 AND widget = ?2";

impl Everyone<'_> {
    /// How a visitor may see a tile of the owner's, or None. The owner is no visitor of their own.
    pub fn admission(&self, visitor: &Visitor, owner: &str, tile: &str) -> Result<Option<Admission>> {
        match visitor {
            Visitor::User { id } => Ok(self.admitted(std::slice::from_ref(id), owner, tile)?.pop().map(|(_, admission)| admission)),
            Visitor::Anonymous => Ok(self.open_to(owner, tile)?.and_then(|open| admit(Standing::Nobody, None, None, &open))),
            Visitor::StandIn { lists } => {
                let Some(open) = self.open_to(owner, tile)? else { return Ok(None) };
                let mut on = self.db.prepare_cached("SELECT list_id FROM audience_lists WHERE owner_id = ? AND widget = ?")?;
                let on = on.query_map([owner, tile], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
                let list = on.iter().any(|list| lists.contains(list)).then_some(Access::View);
                Ok(admit(Standing::StandIn, None, list, &open))
            }
            Visitor::Link { hash } => {
                let is_there = self.link(hash)?.is_some_and(|link| link.owner == owner && link.tile == tile) && self.open_to(owner, tile)?.is_some();
                Ok(is_there.then(|| Admission { via: vec![Way::Link], access: Access::View, named: false }))
            }
        }
    }

    /// Who somebody is on the owner's page; `None` while it is not shown. The owner looks as somebody else, whom `looks_as`
    /// names: `public`, which it is when left out, `signed-in`, or `list:` and the id of a list of theirs. For everybody
    /// else it means nothing.
    pub fn visitor_of_page(&self, owner: &str, signed_in: Option<&str>, looks_as: Option<&str>) -> Result<Option<Visitor>> {
        if !self.page_is_shown(owner)? {
            return Ok(None);
        }
        Ok(match (signed_in, looks_as.unwrap_or("public")) {
            (None, _) => Some(Visitor::Anonymous),
            (Some(id), _) if id != owner => Some(Visitor::User { id: id.to_owned() }),
            (_, "public") => Some(Visitor::Anonymous),
            (_, "signed-in") => Some(Visitor::StandIn { lists: Vec::new() }),
            (_, looks_as) => match looks_as.strip_prefix("list:") {
                Some(list) => self.list(owner, list)?.map(|list| Visitor::StandIn { lists: vec![list.id] }),
                None => None,
            },
        })
    }

    /// Those of many accounts who may see a tile, each with how.
    pub fn admitted(&self, accounts: &[String], owner: &str, tile: &str) -> Result<Vec<(String, Admission)>> {
        let Some(open) = self.open_to(owner, tile)? else { return Ok(Vec::new()) };
        // The smallest access as a text is the strongest: 'edit' comes before 'view'.
        let mut shared = self.db.prepare_cached(
            "SELECT asked.value, EXISTS (SELECT 1 FROM users WHERE id = asked.value),
               (SELECT access FROM person_shares WHERE owner_id = ?1 AND widget = ?2 AND person_id = asked.value),
               (SELECT MIN(a.access) FROM audience_lists a JOIN list_members m ON m.list_id = a.list_id AND m.user_id = asked.value WHERE a.owner_id = ?1 AND a.widget = ?2)
             FROM json_each(?3) asked WHERE asked.value <> ?1",
        )?;
        let asked: BTreeSet<&String> = accounts.iter().collect();
        let mut admitted = Vec::new();
        let mut rows = shared.query(params![owner, tile, serde_json::to_string(&asked)?])?;
        while let Some(row) = rows.next()? {
            let who = if row.get(1)? { Standing::Account } else { Standing::Nobody };
            if let Some(admission) = admit(who, row.get(2)?, row.get(3)?, &open) {
                admitted.push((row.get(0)?, admission));
            }
        }
        Ok(admitted)
    }

    /// None where the owner is not served: what they share is shown to nobody.
    fn open_to(&self, owner: &str, tile: &str) -> Result<Option<Open>> {
        if !self.db.prepare_cached("SELECT 1 FROM standing WHERE id = ?")?.exists([owner])? {
            return Ok(None);
        }
        let everyone = self.db.prepare_cached("SELECT access FROM instance_shares WHERE owner_id = ? AND widget = ?")?.query_one([owner, tile], |row| row.get(0)).optional()?;
        let page = self.page_is_shown(owner)? && self.db.prepare_cached("SELECT 1 FROM page_shares WHERE owner_id = ? AND widget = ?")?.exists([owner, tile])?;
        Ok(Some(Open { everyone, page }))
    }

    /// Who may be told of a change of a tile.
    pub fn viewers(&self, owner: &str, tile: &str) -> Result<Viewers> {
        let open = self.open_to(owner, tile)?;
        Ok(Viewers { accounts: self.people(owner, tile)?, everyone: open.is_some_and(|open| open.everyone.is_some() || open.page) })
    }

    /// Whom a tile is shared with by name, one by one or on a list, without its owner.
    pub fn people(&self, owner: &str, tile: &str) -> Result<Vec<String>> {
        self.column(PEOPLE, [owner, tile])
    }

    /// The owner's tiles that somebody else may change.
    pub fn edited_by_others(&self, owner: &str) -> Result<Vec<String>> {
        self.column(
            "SELECT widget FROM person_shares WHERE owner_id = ?1 AND access = 'edit'
             UNION SELECT a.widget FROM audience_lists a JOIN list_members m ON m.list_id = a.list_id WHERE a.owner_id = ?1 AND a.access = 'edit' AND m.user_id <> ?1
             UNION SELECT widget FROM instance_shares WHERE owner_id = ?1 AND access = 'edit'",
            [owner],
        )
    }

    /// The tiles that others began to share with an account since then, the newest first, each with when that was: the first
    /// time that the account had it in any way. Not one of which that is not known, nor one that everybody had already when
    /// the account was made.
    pub fn newly_shared(&self, account: &str, since: Time, most: u32) -> Result<Vec<(SharedTile, Time)>> {
        let mut shared = self.db.prepare_cached(
            "WITH ways (owner_id, widget, at) AS (
               SELECT owner_id, widget, shared_at FROM person_shares WHERE person_id = ?1
               UNION ALL SELECT a.owner_id, a.widget, max(a.shared_at, m.added_at) FROM list_members m JOIN audience_lists a ON a.list_id = m.list_id
                 WHERE m.user_id = ?1 AND a.owner_id <> ?1
               UNION ALL SELECT s.owner_id, s.widget, CASE WHEN s.shared_at > u.created_at THEN s.shared_at END FROM instance_shares s JOIN users u ON u.id = ?1
                 WHERE s.owner_id <> ?1)
             SELECT owner_id, widget, min(at) AS first FROM ways GROUP BY owner_id, widget
             HAVING count(*) = count(at) AND first >= ?2 ORDER BY first DESC, owner_id, widget LIMIT ?3",
        )?;
        let shared = shared.query_map(params![account, Text(since), most], |row| Ok((SharedTile { owner: row.get(0)?, tile: row.get(1)? }, row.get::<_, Text>(2)?.0)))?;
        Ok(shared.collect::<rusqlite::Result<_>>()?)
    }

    /// Every tile that is shared with an account in another way than on a page.
    pub fn shared_with(&self, account: &str) -> Result<Vec<SharedTile>> {
        let mut shared = self.db.prepare_cached(
            "SELECT owner_id, widget FROM person_shares WHERE person_id = ?1
             UNION SELECT a.owner_id, a.widget FROM list_members m JOIN audience_lists a ON a.list_id = m.list_id WHERE m.user_id = ?1 AND a.owner_id <> ?1
             UNION SELECT owner_id, widget FROM instance_shares WHERE owner_id <> ?1 AND EXISTS (SELECT 1 FROM users WHERE id = ?1)",
        )?;
        let shared = shared.query_map([account], |row| Ok(SharedTile { owner: row.get(0)?, tile: row.get(1)? }))?;
        Ok(shared.collect::<rusqlite::Result<_>>()?)
    }
}
