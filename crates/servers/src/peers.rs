//! The servers this one knows: whose key is whose, and which of them take part.

use rusqlite::{OptionalExtension as _, Row};
use serde::Serialize;

use crate::card::{CARD_MOST, Card, VERSION};
use crate::keys::{KeyId, PublicKey, succeeds};
use crate::name::ServerName;
use crate::outbox::Sending;
use crate::signed::{To, answer_holds};
use crate::standing::{Build, Standing, standing};
use crate::{Answer, DAY, MINUTE, Millis, News, Result, Servers};

/// A card is read anew after this long, for a new key or another build.
pub(crate) const CARD_COUNTS_FOR: Millis = DAY;

/// Why nothing is exchanged with a server.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trouble {
    /// It was never reached, or what answers there is no Tilee that takes part.
    Unknown,
    /// It shows a key that the one it had does not vouch for.
    Doubted,
    /// It says that it was changed.
    Changed,
    /// An administrator shut it out.
    Blocked,
}

/// A server as an administrator sees it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub server: ServerName,
    /// Nothing for a server that was shut out before it was met.
    pub key: Option<KeyId>,
    /// Another key that it shows now and that the one it had does not vouch for.
    pub doubted: Option<KeyId>,
    pub standing: Option<Standing>,
    pub met_at: Option<Millis>,
    pub blocked_at: Option<Millis>,
    /// How many tiles are shared or offered, in either direction.
    pub shares: u32,
}

pub(crate) struct Peer {
    pub key: PublicKey,
    pub build: Option<Build>,
    pub met_at: Millis,
    pub card_at: Millis,
    pub doubted: Option<PublicKey>,
}

impl Peer {
    fn of(row: &Row<'_>) -> rusqlite::Result<Self> {
        let build: Option<String> = row.get("build")?;
        Ok(Self {
            key: row.get("key")?,
            build: build.and_then(|build| serde_json::from_str(&build).ok()),
            met_at: row.get("met_at")?,
            card_at: row.get("card_at")?,
            doubted: row.get("doubted")?,
        })
    }

    pub fn card_is_old(&self, now: Millis) -> bool {
        !(self.card_at..self.card_at + CARD_COUNTS_FOR).contains(&now)
    }
}

impl Servers {
    pub(crate) fn peer(&self, server: &ServerName) -> Result<Option<Peer>> {
        Ok(self.db.prepare_cached("SELECT * FROM peers WHERE server = ?1")?.query_row([server], Peer::of).optional()?)
    }

    pub(crate) fn blocked(&self, server: &ServerName) -> Result<bool> {
        Ok(self.db.prepare_cached("SELECT 1 FROM blocked WHERE server = ?1")?.exists([server])?)
    }

    /// How a server stands, or why nothing is exchanged with it.
    pub(crate) fn takes_part(&self, server: &ServerName) -> Result<Result<Standing, Trouble>> {
        if self.blocked(server)? {
            return Ok(Err(Trouble::Blocked));
        }
        Ok(match self.peer(server)? {
            None => Err(Trouble::Unknown),
            Some(peer) if peer.doubted.is_some() => Err(Trouble::Doubted),
            Some(peer) => match standing(peer.build.as_ref(), &self.releases, self.now()) {
                Standing::Changed => Err(Trouble::Changed),
                standing => Ok(standing),
            },
        })
    }

    /// How a server stands, for whoever sees its name. Nothing while nothing is exchanged with it.
    pub fn standing(&self, server: &ServerName) -> Result<Option<Standing>> {
        Ok(self.takes_part(server)?.ok())
    }

    /// The question for a server's card, for somebody who is about to share with a person there: whoever
    /// answers at that name now is who it is, unless that was asked a moment ago.
    pub fn meet(&mut self, server: &ServerName) -> Result<Option<Sending>> {
        let now = self.now();
        let fresh = self.peer(server)?.is_some_and(|peer| (peer.card_at..peer.card_at + MINUTE).contains(&now));
        let ask = !fresh && *server != self.name && !self.changed() && !self.blocked(server)?;
        Ok(ask.then(|| self.ask_card(server)))
    }

    /// Reads a server's card. Its first one is believed, because it came over https from that server's address;
    /// every later one only if the key that is kept vouches for the key in it. Nothing for what is no card of that server.
    pub(crate) fn met(&mut self, server: &ServerName, answer: &Answer) -> Result<Option<Vec<News>>> {
        let body = answer.body.as_bytes();
        let Some(card) = (answer.status == 200 && body.len() <= CARD_MOST).then(|| serde_json::from_slice::<Card>(body).ok()).flatten() else { return Ok(None) };
        if card.server != *server || !card.speaks.contains(&VERSION) || !answer_holds(&card.key, To::Card, answer.status, &answer.headers, body) {
            return Ok(None);
        }
        let now = self.now();
        let known = self.peer(server)?;
        if let Some(peer) = known.as_ref().filter(|peer| !succeeds(server, &peer.key, &card.key, &card.before)) {
            self.db.execute("UPDATE peers SET doubted = ?2, card_at = ?3 WHERE server = ?1", (server, card.key, now))?;
            return Ok(Some(if peer.doubted == Some(card.key) { Vec::new() } else { vec![News::Doubted { server: server.clone() }] }));
        }
        let stands = |build: Option<&Build>| standing(build, &self.releases, now);
        let (before, after) = (known.map(|peer| stands(peer.build.as_ref())), stands(card.build.as_ref()));
        let build = card.build.map(|build| serde_json::to_string(&build).expect("a build is JSON"));
        self.db.execute(
            "INSERT INTO peers (server, key, build, met_at, card_at) VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT DO UPDATE SET key = excluded.key, build = excluded.build, card_at = excluded.card_at, doubted = NULL",
            (server, card.key, build, now),
        )?;
        Ok(Some(if before == Some(after) { Vec::new() } else { vec![News::Met { server: server.clone(), standing: after }] }))
    }

    /// Every server this one knows or shuts out, by name.
    pub fn known(&self) -> Result<Vec<Known>> {
        let now = self.now();
        let mut all = self.db.prepare(
            "SELECT names.server AS server, p.key, p.build, p.met_at, p.card_at, p.doubted, b.at AS blocked_at,
               (SELECT count(*) FROM given g WHERE g.server = names.server AND g.state <> 'ended')
                 + (SELECT count(*) FROM received r WHERE r.server = names.server AND r.state <> 'ended') AS shares
             FROM (SELECT server FROM peers UNION SELECT server FROM blocked) names
             LEFT JOIN peers p ON p.server = names.server LEFT JOIN blocked b ON b.server = names.server
             ORDER BY names.server",
        )?;
        let known = all.query_map([], |row| {
            let peer = row.get::<_, Option<PublicKey>>("key")?.map(|_| Peer::of(row)).transpose()?;
            Ok(Known {
                server: row.get("server")?,
                key: peer.as_ref().map(|peer| peer.key.id()),
                doubted: peer.as_ref().and_then(|peer| peer.doubted).map(|key| key.id()),
                standing: peer.as_ref().map(|peer| standing(peer.build.as_ref(), &self.releases, now)),
                met_at: peer.as_ref().map(|peer| peer.met_at),
                blocked_at: row.get("blocked_at")?,
                shares: row.get("shares")?,
            })
        })?;
        Ok(known.collect::<rusqlite::Result<_>>()?)
    }

    /// Takes the key that a doubted server shows for its own, after an administrator asked its operator. Says whether there was one.
    pub fn trust(&mut self, server: &ServerName) -> Result<bool> {
        self.lanes.remove(server);
        // Its card is read again before anything is said, for what else stands in it.
        Ok(self.db.execute("UPDATE peers SET key = doubted, doubted = NULL, card_at = 0 WHERE server = ?1 AND doubted IS NOT NULL", [server])? > 0)
    }

    /// Shuts a server out: every share with it ends, and nothing it says is heard.
    pub fn block(&mut self, server: &ServerName) -> Result<()> {
        let now = self.now();
        let change = self.db.transaction()?;
        change.execute("INSERT INTO blocked (server, at) VALUES (?1, ?2) ON CONFLICT DO NOTHING", (server, now))?;
        for table in ["given", "received"] {
            change.execute(
                &format!("UPDATE {table} SET state = 'ended', why = 'blocked', ended_at = ?2, owes = 'end', owed_at = ?2 WHERE server = ?1 AND state <> 'ended'"),
                (server, now),
            )?;
        }
        Ok(change.commit()?)
    }

    pub fn unblock(&mut self, server: &ServerName) -> Result<bool> {
        Ok(self.db.execute("DELETE FROM blocked WHERE server = ?1", [server])? > 0)
    }

    /// Forgets servers with which nothing was ever shared. A key that is in doubt stays, or forgetting would settle the doubt.
    pub(crate) fn forget_peers(&mut self, now: Millis) -> Result<()> {
        self.db.execute(
            "DELETE FROM peers WHERE card_at < ?1 AND doubted IS NULL AND server NOT IN (SELECT server FROM given UNION SELECT server FROM received UNION SELECT server FROM blocked)",
            [now - CARD_COUNTS_FOR],
        )?;
        Ok(())
    }
}
