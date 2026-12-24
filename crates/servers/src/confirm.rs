//! Sharing with a person on another server, in two steps, after the way a bank confirms a payment:
//! this server says what would be shared, and the owner confirms exactly that.

use serde::{Deserialize, Serialize};

use crate::accounts::Account;
use crate::given::{Given, NewShare};
use crate::keys::Random;
use crate::name::ServerName;
use crate::standing::Standing;
use crate::words::Titles;
use crate::{Error, MINUTE, Millis, No, Result, Servers};

/// How long the owner has for the second step.
const PROPOSAL_STANDS: Millis = 5 * MINUTE;
/// How many people on other servers one tile is shared with or offered to.
const PEOPLE_PER_TILE: u32 = 50;
/// How many proposals wait at once, of everybody together. The oldest goes first.
const PROPOSALS: usize = 1000;

/// What an owner wants to share, and with whom.
#[derive(Clone, Debug, Deserialize)]
pub struct Wish {
    /// The session in which it is asked, and in which alone it can be confirmed.
    pub session: String,
    pub owner: Account,
    pub widget: String,
    pub titles: Titles,
    pub handle: String,
    pub server: ServerName,
}

/// What the owner is shown before they confirm.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Proposal {
    /// Good for one confirmation of exactly this, in the same session.
    pub code: Random,
    pub until: Millis,
    pub widget: String,
    pub titles: Titles,
    pub handle: String,
    pub server: ServerName,
    pub standing: Standing,
}

pub(crate) struct Proposed {
    pub wish: Wish,
    pub until: Millis,
    standing: Standing,
}

impl Servers {
    /// The first step. The other server has to be known by now ([`Servers::meet`]).
    pub fn propose(&mut self, wish: Wish) -> Result<Proposal> {
        let now = self.now();
        let standing = self.may_give(&wish)?;
        self.proposals.retain(|_, proposed| proposed.until > now);
        while self.proposals.len() >= PROPOSALS {
            let Some(oldest) = self.proposals.iter().min_by_key(|(_, proposed)| proposed.until).map(|(code, _)| *code) else { break };
            self.proposals.remove(&oldest);
        }
        let (code, until) = (Random::random(), now + PROPOSAL_STANDS);
        let Wish { widget, titles, handle, server, .. } = wish.clone();
        self.proposals.insert(code, Proposed { wish, until, standing });
        Ok(Proposal { code, until, widget, titles, handle, server, standing })
    }

    /// The widget that a code would share, for whoever is to see that it is still what was shown.
    pub fn proposed(&self, session: &str, owner: &str, code: &Random) -> Option<&str> {
        self.proposals.get(code).filter(|proposed| proposed.wish.session == session && proposed.wish.owner.id == owner).map(|proposed| proposed.wish.widget.as_str())
    }

    /// The second step: `titles` is what the tile is called now. The code is used up, whatever comes of it.
    pub fn confirm(&mut self, session: &str, owner: &str, code: &Random, titles: &Titles) -> Result<Given> {
        let theirs = self.proposed(session, owner, code).is_some();
        let proposed = theirs.then(|| self.proposals.remove(code)).flatten().filter(|proposed| proposed.until > self.now());
        let Proposed { wish, standing, .. } = proposed.ok_or(Error::No(No::Code))?;
        if self.may_give(&wish)? != standing || *titles != wish.titles {
            return Err(Error::No(No::Different));
        }
        let Wish { owner, widget, titles, handle, server, .. } = wish;
        self.give(NewShare { owner, widget, titles, handle, server })
    }

    fn may_give(&self, wish: &Wish) -> Result<Standing> {
        if self.changed() {
            return Err(Error::No(No::OwnBuild));
        }
        let standing = self.takes_part(&wish.server)?.map_err(|trouble| Error::No(No::Server(trouble)))?;
        let (people, already) = self.db.query_row(
            "SELECT count(*), coalesce(sum(server = ?3 AND handle = ?4), 0) FROM given WHERE owner = ?1 AND widget = ?2 AND state <> 'ended'",
            (&wish.owner.id, &wish.widget, &wish.server, &wish.handle),
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, u32>(1)?)),
        )?;
        match (already, people) {
            (0, 0..PEOPLE_PER_TILE) => Ok(standing),
            (0, _) => Err(Error::No(No::Full)),
            _ => Err(Error::No(No::Already)),
        }
    }
}
