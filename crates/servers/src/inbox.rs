//! What other servers say to this one: whether it is really them, and what comes of it.

use serde::{Deserialize, Serialize};
use serde_json::json;
use serde_json::value::RawValue;

use crate::accounts::Account;
use crate::keys::Random;
use crate::name::ServerName;
use crate::outbox::Sending;
use crate::pace::CLOCKS_DIFFER;
use crate::signed::{Claim, Headers, To, read_request};
use crate::words::{Data, Have, MESSAGE_MOST, Page, Person, Refusal, Refused, Say, Tile, TileNamed, Why, read_say};
use crate::{Answer, Millis, News, Reason, Result, Servers};

/// How it goes on with a message that came in.
#[derive(Debug, Serialize)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum Step {
    /// The hub answers with this, and tells its people the news.
    Answer { answer: Answer, news: Vec<News> },
    /// The hub finds this out and comes back with it ([`Servers::reply`]).
    Ask { question: Random, about: About },
}

/// What only the hub can find out.
#[derive(Debug, Serialize)]
#[serde(tag = "about", rename_all = "snake_case")]
pub enum About {
    /// Another server's card. How that went is said by [`Servers::sent`], and the reply is [`Fact::Asked`].
    Card { sending: Sending },
    /// The number of the account that has this handle.
    Person { handle: String },
    /// A tile as its owner has it published now, with its page and data where the other server has other versions.
    Tile { owner: String, widget: String, have: Have },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "fact", rename_all = "snake_case")]
pub enum Fact {
    Asked,
    /// Nothing when nobody has the handle, or nobody who can take an offer.
    Person {
        id: Option<String>,
    },
    /// The owner no longer has or publishes the tile.
    Gone,
    /// The tile is there, and nobody else gets it at the moment.
    NotNow,
    /// `manifest` and the data's `value` are JSON, passed on as they are written.
    Tile {
        from: Account,
        manifest: String,
        page: Option<Page>,
        data: Option<DataText>,
    },
}

#[derive(Debug, Deserialize)]
pub struct DataText {
    pub version: String,
    pub at: Option<String>,
    pub value: String,
}

/// A message that waits for a fact.
pub(crate) struct Asked {
    pub at: Millis,
    claim: Claim,
    waits: Waits,
}

enum Waits {
    Card { body: String },
    Offer { share: Random, from: Person, tile: TileNamed, handle: String, most: u32 },
    Read { share: Random },
}

impl Servers {
    /// Takes a message from another server, or from somebody who says to be one.
    pub fn receive(&mut self, headers: &Headers, body: String) -> Result<Step> {
        let Ok(claim) = read_request(&self.name, headers, body.as_bytes()) else {
            // There is no signature that an answer could be bound to, so nobody can take this one for more than it is.
            let body = json!(Refused { refused: Refusal::NotSigned }).to_string();
            return Ok(Step::Answer {
                answer: Answer { status: Refusal::NotSigned.status(), headers: Headers::default(), body },
                news: vec![News::Refused { server: None, why: Refusal::NotSigned }],
            });
        };
        let now = self.now();
        let made = Millis::try_from(claim.created).unwrap_or(Millis::MAX).saturating_mul(1000);
        if !(now - CLOCKS_DIFFER..=now + CLOCKS_DIFFER).contains(&made) || made < self.started || claim.from == self.name {
            return Ok(self.refuse(&claim, Refusal::NotSigned));
        }
        let known = self.peer(&claim.from)?.is_some_and(|peer| peer.key.id() == claim.key && !peer.card_is_old(now));
        if !known && self.pace.card(&claim.from, now) {
            let sending = self.ask_card(&claim.from);
            return Ok(self.ask(claim, Waits::Card { body }, About::Card { sending }));
        }
        self.prove(claim, &body)
    }

    /// Goes on with a message, now that the hub found out what it was asked. One that waited too long is no longer here.
    pub fn reply(&mut self, question: &Random, fact: Fact) -> Result<Option<Step>> {
        let Some(Asked { claim, waits, .. }) = self.asked.remove(question) else { return Ok(None) };
        let step = match (waits, fact) {
            (Waits::Card { body }, _) => self.prove(claim, &body)?,
            // Whether anybody has that handle is not told.
            (Waits::Offer { share, from, tile, handle, most }, Fact::Person { id }) => {
                let news = match id {
                    Some(id) if !self.blocked(&claim.from)? => self.offered(&claim.from, &share, &from, &tile, (&id, &handle), most)?,
                    _ => Vec::new(),
                };
                self.done(&claim, news)
            }
            (Waits::Read { share }, Fact::Tile { from, manifest, page, data }) => self.give_out(&claim, &share, from, manifest, page, data)?,
            (Waits::Read { share }, Fact::Gone) => {
                if let Some(given) = self.given_share(&share)? {
                    self.tile_gone(&given.owner, &given.widget)?;
                }
                self.refuse(&claim, Refusal::Gone)
            }
            _ => self.refuse(&claim, Refusal::NotNow),
        };
        Ok(Some(step))
    }

    /// Whether the message is from the server it names, which may take part, and is not said a second time.
    fn prove(&mut self, claim: Claim, body: &str) -> Result<Step> {
        let now = self.now();
        if !self.peer(&claim.from)?.is_some_and(|peer| peer.doubted.is_none() && claim.holds(&peer.key)) {
            return Ok(self.refuse(&claim, Refusal::NotSigned));
        }
        let Ok(standing) = self.takes_part(&claim.from)? else { return Ok(self.refuse(&claim, Refusal::NotWelcome)) };
        if self.pace.seen(&claim.from, &claim.nonce) {
            return Ok(self.refuse(&claim, Refusal::NotSigned));
        }
        let most = standing.most();
        let stranger = !self.shares_with(&claim.from)?;
        if !self.pace.message(&claim.from, claim.nonce, most.messages_a_minute, stranger, now) {
            return Ok(self.refuse(&claim, Refusal::SlowDown));
        }
        // It is there, so what waits for it can go.
        self.lanes.remove(&claim.from);
        let Some(say) = read_say(body.as_bytes()) else { return Ok(self.refuse(&claim, Refusal::NotUnderstood)) };
        match say {
            Say::Offer { share, to, from, tile, may: _ } => {
                if self.knows_offer(&claim.from, &share)? {
                    return Ok(self.done(&claim, Vec::new()));
                }
                if !self.pace.offer(&claim.from, most.offers_an_hour, now) {
                    return Ok(self.refuse(&claim, Refusal::SlowDown));
                }
                Ok(self.ask(claim, Waits::Offer { share, from, tile, handle: to.clone(), most: most.offers_waiting }, About::Person { handle: to }))
            }
            Say::Accept { share, person } => Ok(match self.taken(&claim.from, &share, &person)? {
                Some(news) => self.done(&claim, news),
                None => self.refuse(&claim, Refusal::Gone),
            }),
            Say::Read { share, have } => Ok(match self.reads(&claim.from, &share)? {
                Some((owner, widget)) => self.ask(claim, Waits::Read { share }, About::Tile { owner, widget, have }),
                None => self.refuse(&claim, Refusal::Gone),
            }),
            Say::Changed { share } => Ok(match self.outdated(&claim.from, &share)? {
                Some(news) => self.done(&claim, news),
                None => self.refuse(&claim, Refusal::Gone),
            }),
            Say::End { share, why } => {
                let mut news = self.given_ends(&claim.from, &share, why)?;
                if why == Why::Stopped {
                    news.extend(self.received_ends(&claim.from, &share, Reason::Stopped)?);
                }
                Ok(self.done(&claim, news))
            }
        }
    }

    /// The tile goes out only if it is still shared now, after the hub took its time to read it.
    fn give_out(&mut self, claim: &Claim, share: &Random, from: Account, manifest: String, page: Option<Page>, data: Option<DataText>) -> Result<Step> {
        if self.reads(&claim.from, share)?.is_none() {
            return Ok(self.refuse(claim, Refusal::Gone));
        }
        let data = data.map(|data| Ok::<_, serde_json::Error>(Data { version: data.version, at: data.at, value: RawValue::from_string(data.value)? })).transpose();
        let (Ok(manifest), Ok(data)) = (RawValue::from_string(manifest), data) else { return Ok(self.refuse(claim, Refusal::NotNow)) };
        let answer = self.signed(To::Request(claim.signature()), 200, &Tile { from: self.ids.told(from), manifest, page, data });
        Ok(if answer.body.len() > MESSAGE_MOST { self.refuse(claim, Refusal::NotNow) } else { Step::Answer { answer, news: Vec::new() } })
    }

    fn shares_with(&self, server: &ServerName) -> Result<bool> {
        let any = "SELECT 1 FROM given WHERE server = ?1 AND state <> 'ended' UNION ALL SELECT 1 FROM received WHERE server = ?1 AND state <> 'ended'";
        Ok(self.db.prepare_cached(any)?.exists([server])?)
    }

    fn ask(&mut self, claim: Claim, waits: Waits, about: About) -> Step {
        let question = Random::random();
        self.asked.insert(question, Asked { at: self.now(), claim, waits });
        Step::Ask { question, about }
    }

    fn done(&self, claim: &Claim, news: Vec<News>) -> Step {
        Step::Answer { answer: self.signed(To::Request(claim.signature()), 200, &json!({})), news }
    }

    fn refuse(&self, claim: &Claim, refused: Refusal) -> Step {
        let server = (refused != Refusal::NotSigned).then(|| claim.from.clone());
        Step::Answer { answer: self.signed(To::Request(claim.signature()), refused.status(), &Refused { refused }), news: vec![News::Refused { server, why: refused }] }
    }
}
