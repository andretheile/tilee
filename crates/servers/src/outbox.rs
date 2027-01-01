//! What this server says to others: which message goes next to whom, and what its answer means.
//!
//! What another server has yet to hear stands on the share itself (`owes`), so nothing is lost when
//! this one stops, and a later word takes the place of an earlier one that was not said yet.

use std::collections::BTreeSet;

use serde::Serialize;

use crate::accounts::Account;
use crate::card::CARD;
use crate::given::titles;
use crate::keys::{Random, Signature};
use crate::name::ServerName;
use crate::peers::{CARD_COUNTS_FOR, Trouble};
use crate::signed::{Headers, INBOX, To, answer_holds, sign_request};
use crate::words::{May, Refusal, Refused, Say, TileNamed, Why, read_tile};
use crate::{Answer, DAY, HOUR, MINUTE, Millis, News, Reason, Result, Servers, store};

/// How many requests are on their way at once.
const AT_ONCE: usize = 8;
/// How long to wait after each failure in a row before that server is tried again.
const PATIENCE: [Millis; 7] = [10_000, MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR, 12 * HOUR];

/// A request that the hub makes: `POST` with a message, `GET` without one.
#[derive(Debug, Serialize)]
pub struct Sending {
    pub id: Random,
    pub to: ServerName,
    pub path: &'static str,
    pub message: Option<Signed>,
}

#[derive(Debug, Serialize)]
pub struct Signed {
    pub headers: Headers,
    pub body: String,
}

#[derive(Debug, Serialize)]
pub struct Due {
    pub sendings: Vec<Sending>,
    /// In how many milliseconds something will be due that is not yet.
    pub wait: Option<Millis>,
}

/// How it goes with a server that did not answer.
#[derive(Default)]
pub(crate) struct Lane {
    failures: usize,
    tried: Millis,
    until: Millis,
}

pub(crate) struct Flying {
    to: ServerName,
    what: What,
}

enum What {
    Card,
    Message { share: Random, side: Side, said: Said, signature: Signature },
}

store::words! {
    /// What a share still has to have said. `read` is asked for by looks and never written down.
    Said {
        Offer = "offer",
        Accept = "accept",
        Changed = "changed",
        End = "end",
        Read = "read",
    }
}

/// The side of a share that this server has, which is where its row stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Given,
    Received,
}

/// A message that is due: about which share, and what.
struct Owed {
    to: ServerName,
    share: Random,
    side: Side,
    said: Said,
}

impl Servers {
    pub(crate) fn ask_card(&mut self, server: &ServerName) -> Sending {
        let id = Random::random();
        self.flying.insert(id, Flying { to: server.clone(), what: What::Card });
        Sending { id, to: server.clone(), path: CARD, message: None }
    }

    /// What can be sent now, one request at a time to each server. How each went is to be said by [`Servers::sent`], whatever happened.
    pub fn due(&mut self) -> Result<Due> {
        let now = self.now();
        let mut due = Due { sendings: Vec::new(), wait: None };
        let mut busy: BTreeSet<ServerName> = self.flying.values().map(|flying| flying.to.clone()).collect();
        for owed in self.owed()? {
            if self.flying.len() >= AT_ONCE {
                break;
            }
            if busy.contains(&owed.to) {
                continue;
            }
            let later = match self.lanes.get(&owed.to).map(|lane| lane.until).filter(|until| *until > now) {
                Some(until) => Some(until),
                None => match self.send(&owed, now)? {
                    Next::Send(sending) => {
                        due.sendings.push(sending);
                        None
                    }
                    Next::Later(until) => Some(until),
                    // There may be another message for the same server.
                    Next::Nothing => continue,
                },
            };
            busy.insert(owed.to);
            due.wait = later.map(|until| until - now).into_iter().chain(due.wait).min();
        }
        Ok(due)
    }

    /// Everything that has yet to be said, in the order it came up, and then the tiles that somebody waits for.
    fn owed(&self) -> Result<Vec<Owed>> {
        let mut all = self.db.prepare_cached(
            "SELECT server, share, 1 AS given, owes, owed_at FROM given WHERE owes IS NOT NULL
             UNION ALL SELECT server, share, 0, owes, owed_at FROM received WHERE owes IS NOT NULL ORDER BY owed_at",
        )?;
        let row = |row: &rusqlite::Row<'_>| Ok(Owed { to: row.get(0)?, share: row.get(1)?, side: if row.get(2)? { Side::Given } else { Side::Received }, said: row.get(3)? });
        let mut all = all.query_map([], row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        all.extend(self.wanted.iter().map(|(server, share)| Owed { to: server.clone(), share: *share, side: Side::Received, said: Said::Read }));
        Ok(all)
    }

    /// Whether the other server was asked for this tile and did not answer yet.
    pub(crate) fn is_reading(&self, from: &ServerName, tile: &Random) -> bool {
        let is_it = |what: &What| matches!(what, What::Message { share, said: Said::Read, .. } if share == tile);
        self.flying.values().any(|flying| flying.to == *from && is_it(&flying.what))
    }

    fn send(&mut self, owed: &Owed, now: Millis) -> Result<Next> {
        let trouble = self.takes_part(&owed.to)?.err();
        let Some(peer) = self.peer(&owed.to)?.filter(|peer| !peer.card_is_old(now) || trouble == Some(Trouble::Blocked)) else {
            return Ok(Next::Send(self.ask_card(&owed.to)));
        };
        // Even a server that may not take part, or no longer, is told that a share is over.
        if peer.doubted.is_some() || (trouble.is_some() && owed.said != Said::End) {
            return Ok(if trouble == Some(Trouble::Blocked) { Next::Nothing } else { Next::Later(peer.card_at + CARD_COUNTS_FOR) });
        }
        let Some(say) = self.say(owed)? else { return Ok(Next::Nothing) };
        let body = serde_json::to_string(&say).expect("what servers say is always JSON");
        let created = (now / 1000).max(0).cast_unsigned();
        let (headers, signature) = sign_request(&self.key, &self.name, &owed.to, created, body.as_bytes());
        let id = Random::random();
        self.flying.insert(id, Flying { to: owed.to.clone(), what: What::Message { share: owed.share, side: owed.side, said: owed.said, signature } });
        Ok(Next::Send(Sending { id, to: owed.to.clone(), path: INBOX, message: Some(Signed { headers, body }) }))
    }

    /// The message as it is now. Nothing if the share no longer has it to say.
    fn say(&mut self, owed: &Owed) -> Result<Option<Say>> {
        let share = owed.share;
        let key = (&owed.to, &share);
        Ok(match (owed.said, owed.side) {
            (Said::Offer, _) => {
                let mut offer = self.db.prepare_cached("SELECT * FROM given WHERE server = ?1 AND share = ?2")?;
                Some(offer.query_row(key, |row| {
                    let owner = Account { id: row.get("owner")?, handle: row.get("owner_handle")?, name: row.get("owner_name")? };
                    Ok(Say::Offer {
                        share,
                        to: row.get("handle")?,
                        from: self.ids.told(owner),
                        tile: TileNamed { name: row.get("widget")?, titles: titles(row)? },
                        may: May::Look,
                    })
                })?)
            }
            (Said::Accept, _) => {
                let mut accept = self.db.prepare_cached("SELECT person, person_handle, person_name FROM received WHERE server = ?1 AND share = ?2")?;
                let person = accept.query_row(key, |row| Ok(Account { id: row.get(0)?, handle: row.get(1)?, name: row.get(2)? }))?;
                Some(Say::Accept { share, person: self.ids.told(person) })
            }
            (Said::Changed, _) => {
                // From here on it is told. If this fails it is not, and if it reads meanwhile it may be told again.
                self.db.prepare_cached("UPDATE given SET owes = NULL, owed_at = NULL, told = 1 WHERE server = ?1 AND share = ?2")?.execute(key)?;
                Some(Say::Changed { share })
            }
            (Said::Read, _) => {
                self.wanted.remove(&(owed.to.clone(), share));
                self.have(&owed.to, &share)?.map(|have| Say::Read { share, have })
            }
            (Said::End, Side::Given) => Some(Say::End { share, why: Why::Stopped }),
            (Said::End, Side::Received) => {
                let why: Reason = self.db.prepare_cached("SELECT why FROM received WHERE server = ?1 AND share = ?2")?.query_row(key, |row| row.get(0))?;
                Some(Say::End { share, why: if why == Reason::Declined { Why::Declined } else { Why::Left } })
            }
        })
    }

    /// How a request went: with its answer, or without one when none came.
    pub fn sent(&mut self, id: &Random, answer: Option<&Answer>) -> Result<Vec<News>> {
        let Some(Flying { to, what }) = self.flying.remove(id) else { return Ok(Vec::new()) };
        let What::Message { share, side, said, signature } = what else {
            let news = answer.map(|answer| self.met(&to, answer)).transpose()?.flatten();
            if news.is_some() {
                self.lanes.remove(&to);
            } else {
                self.unanswered(&to)?;
            }
            return Ok(news.unwrap_or_default());
        };
        // An answer that the other server did not sign says nothing, not even that a share is over.
        let key = self.peer(&to)?.map(|peer| peer.key);
        let signed = answer.filter(|answer| key.is_some_and(|key| answer_holds(&key, To::Request(&signature), answer.status, &answer.headers, answer.body.as_bytes())));
        let reply = match signed {
            Some(answer) if answer.status == 200 => Some(Ok(&answer.body)),
            Some(answer) => serde_json::from_str::<Refused>(&answer.body).ok().map(|refused| Err(refused.refused)),
            None => None,
        };
        let Some(reply) = reply.filter(|reply| !matches!(reply, Err(Refusal::SlowDown | Refusal::NotSigned))) else {
            self.unanswered(&to)?;
            self.unsaid(&to, &share, said)?;
            return Ok(Vec::new());
        };
        self.lanes.remove(&to);
        match (said, reply) {
            (Said::Offer | Said::Accept | Said::End, Ok(_)) | (Said::End, Err(_)) => {
                self.said(&to, &share, side, said)?;
                if side == Side::Given {
                    return Ok(self.given_share(&share)?.map(|share| News::Heard { share }).into_iter().collect());
                }
                if said == Said::Accept {
                    self.wanted.insert((to, share));
                }
                Ok(Vec::new())
            }
            (Said::Offer, Err(_)) => self.given_ends(&to, &share, Why::Stopped),
            (Said::Accept, Err(why)) => self.received_ends(&to, &share, if why == Refusal::Gone { Reason::Stopped } else { Reason::Refused }),
            (Said::Changed, Err(Refusal::Gone)) => self.given_ends(&to, &share, Why::Left),
            (Said::Changed, _) => Ok(Vec::new()),
            (Said::Read, Ok(body)) => match read_tile(body.as_bytes()).map(|tile| self.keep(&to, &share, tile)).transpose()?.flatten() {
                Some(news) => Ok(news),
                None => self.not_read(&to, &share, false),
            },
            (Said::Read, Err(Refusal::Gone)) => self.received_ends(&to, &share, Reason::Stopped),
            (Said::Read, Err(why)) => self.not_read(&to, &share, matches!(why, Refusal::NotNow | Refusal::NotWelcome)),
        }
    }

    /// The other server has heard it: it is no longer owed, unless something else is by now.
    fn said(&mut self, to: &ServerName, share: &Random, side: Side, said: Said) -> Result<()> {
        let table = if side == Side::Given { "given" } else { "received" };
        self.db.execute(&format!("UPDATE {table} SET owes = NULL, owed_at = NULL WHERE server = ?1 AND share = ?2 AND owes = ?3"), (to, share, said))?;
        self.db.execute(&format!("DELETE FROM {table} WHERE server = ?1 AND share = ?2 AND forgotten = 1 AND owes IS NULL"), (to, share))?;
        Ok(())
    }

    /// It has not, and is to be told again.
    fn unsaid(&mut self, to: &ServerName, share: &Random, said: Said) -> Result<()> {
        if said == Said::Changed {
            let again = "UPDATE given SET owes = 'changed', owed_at = ?3, told = 0 WHERE server = ?1 AND share = ?2 AND state = 'accepted' AND told = 1";
            self.db.execute(again, (to, share, self.now()))?;
        }
        if said == Said::Read {
            self.not_read(to, share, false)?;
            self.wanted.insert((to.clone(), *share));
        }
        Ok(())
    }

    /// A server that did not answer, or not as itself, is left alone for a while. One of the two may have a new key,
    /// or somebody else that name by now, so its card is read before anything more is said to it.
    fn unanswered(&mut self, server: &ServerName) -> Result<()> {
        let now = self.now();
        self.db.execute("UPDATE peers SET card_at = 0 WHERE server = ?1", [server])?;
        self.lanes.retain(|_, lane| lane.until > now - DAY);
        let lane = self.lanes.entry(server.clone()).or_default();
        lane.until = now + PATIENCE[lane.failures.min(PATIENCE.len() - 1)];
        lane.tried = now;
        lane.failures += 1;
        Ok(())
    }

    /// Somebody waits for this server now: it is tried again a minute after the last time, however often it did not answer.
    pub(crate) fn try_soon(&mut self, server: &ServerName) {
        if let Some(lane) = self.lanes.get_mut(server) {
            lane.until = lane.until.min(lane.tried + MINUTE);
        }
    }
}

enum Next {
    Send(Sending),
    Later(Millis),
    Nothing,
}
