//! Passkeys: a person adds up to ten beside their password, and signs in with one of them alone.
//!
//! A server asks for a passkey that the device finds by itself, for the person's own check each time (a fingerprint, a
//! face or a PIN) and for no word about who made the device. What it accepts is for its own address, which no request
//! names. The person is always the one that the session signed in, also while it acts for a page account.
//!
//! Whoever fails to sign in learns nothing of why: a credential that nobody has, one that does not fit this server any
//! more, a wrong signature, a counter that went back and a suspended account cost the same check of a signature and get
//! the same answer.

mod ceremony;
mod challenges;
mod cose;
mod settings;
mod store;

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tilee_kit::clients::Client;
use tilee_kit::limits::{Failures, Rate, Wait};
use tilee_kit::secrets::hash;
use tilee_log::Log;
use tilee_storage::{Error, Everyone, Time};
use tokio::sync::Semaphore;

use crate::mail::{Notice, Report};
use crate::server::{Server, Session, Way};
use ceremony::Claim;
use challenges::{Challenges, LIFE};
use cose::{Algorithm, PublicKey};
use store::{Passkey, Transport};

pub use ceremony::{Assertion, Made, Refused};
pub use settings::Settings;

const WINDOW: Duration = Duration::from_secs(15 * 60);
/// What a client may try within the window, and how often it may fail with one credential. A password has limits of its
/// own, so that neither uses up the other's.
const TRIES: usize = 30;
const FAILURES: usize = 5;
/// How many are checked at once.
const CHECKS: usize = 4;

/// The passkeys of a server that has them.
pub struct Passkeys {
    server: Server,
    settings: Settings,
    challenges: Arc<Challenges>,
    stand_in: PublicKey,
    tries: Rate<Client>,
    failures: Failures<(String, Client)>,
    checks: Semaphore,
}

/// A person's passkeys, as the page gets them.
#[derive(Debug, Serialize)]
pub struct Own {
    passkeys: Vec<Info>,
    /// How many a person may have.
    max: usize,
    /// The host that a new one is made for.
    address: String,
}

/// One of them.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub id: String,
    /// The person's own words.
    pub name: String,
    pub created_at: Time,
    pub last_used_at: Option<Time>,
    /// The device says that it is on others of the person's too.
    pub synced: bool,
    pub made_for: String,
    pub algorithm: String,
    /// Whether it signs in now; if not, `problem` says why.
    pub fits: bool,
    pub problem: Option<Problem>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Problem {
    /// The server had another address when it was made.
    Address,
    /// The server does not accept its kind of signature any more.
    Algorithm,
}

/// What a browser needs to ask its device.
#[derive(Debug)]
pub struct Asked {
    pub options: Value,
    /// For the browser to keep until `ends`, and to send with the answer.
    pub cookie: String,
    pub ends: Time,
}

/// Why nothing was done with a person's passkeys.
#[derive(Debug, thiserror::Error)]
pub enum NotDone {
    #[error("the session signs nobody in any more")]
    SignedOut,
    #[error("a person has at most {} passkeys", store::MOST)]
    TooMany,
    #[error("too many people are adding a passkey")]
    Busy,
    /// The session did not ask for one within the last minutes.
    #[error("no passkey was asked for")]
    NotAskedFor,
    #[error("the passkey is not taken: {0:?}")]
    Refused(Refused),
    #[error("the person has no such passkey")]
    NotThere,
    #[error(transparent)]
    Storage(#[from] Error),
}

/// Why nobody was signed in.
#[derive(Debug, thiserror::Error)]
pub enum Denied {
    #[error("the client tried too often")]
    TooManyTries(Wait),
    #[error("the client failed too often with this credential")]
    TooManyFailures(Wait),
    #[error("too many passkeys are being checked")]
    Busy,
    /// Whatever it was.
    #[error("the passkey signs nobody in")]
    BadPasskey,
    #[error(transparent)]
    Storage(#[from] Error),
}

impl Passkeys {
    #[must_use]
    pub fn new(server: Server, settings: Settings) -> Self {
        Self {
            challenges: Arc::new(Challenges::new(&server.secret)),
            server,
            settings,
            stand_in: PublicKey::nobodys(),
            tries: Rate::new(TRIES, WINDOW),
            // Nobody guesses a passkey. So when there is no room it forgets, and refuses nobody because of others.
            failures: Failures::new(FAILURES, WINDOW).room_for(50_000).forgetting(),
            checks: Semaphore::new(CHECKS),
        }
    }
    /// Notes the address of this server, once at its start. The first time it has another one than before, whoever runs
    /// it is told that the passkeys made for the old one sign nobody in any more; the log says so each time.
    pub async fn note_address(&self) -> Result<(), Error> {
        let (host, mail) = (self.host(), self.server.mail.clone());
        let look = move |everyone: &Everyone<'_>| {
            let (last, others) = (store::note_host(everyone, &host)?, store::of_other_hosts(everyone, &host)?);
            let old = last.filter(|last| *last != host);
            if let Some(old) = old.clone().filter(|_| !others.is_empty()) {
                let passkeys = others.iter().map(|(_, passkeys, _)| passkeys).sum();
                mail.report(everyone, Report::PasskeysOfOtherAddress { old, new: host.clone(), passkeys, accounts: store::accounts_of_other_hosts(everyone, &host)? })?;
            }
            Ok::<_, Error>((old, others))
        };
        let (old, others) = self.server.directory.change(look).await?;
        let host = &self.settings.site.host;
        if let Some(old) = old {
            self.server.log.warn("passkeys.address-changed", &[("from", &old), ("to", host)]);
        }
        for (address, passkeys, accounts) in &others {
            self.server.log.warn("passkeys.other-address", &[("address", address), ("passkeys", passkeys), ("accounts", accounts), ("signing-in-under", host)]);
        }
        Ok(())
    }

    /// Those of the person that this session signed in.
    pub async fn own(&self, session: &str) -> Result<Own, NotDone> {
        let session = session.to_owned();
        let own = self.server.directory.look(move |everyone| Ok::<_, NotDone>(store::of(everyone, &person(everyone, &session)?)?)).await?;
        Ok(Own { passkeys: own.into_iter().map(|passkey| self.info(passkey)).collect(), max: store::MOST, address: self.host() })
    }

    /// What the browser needs to have a passkey made, for the person of a session who gave their password just now.
    pub async fn ask_to_add(&self, session: &str) -> Result<Value, NotDone> {
        let (of, host) = (session.to_owned(), self.host());
        let look = move |everyone: &Everyone<'_>| {
            let person = person(everyone, &of)?;
            if store::of(everyone, &person)?.len() >= store::MOST {
                return Err(NotDone::TooMany);
            }
            let profile = everyone.account(&person)?.ok_or(NotDone::SignedOut)?;
            Ok((store::user_handle_for_new(everyone, &person)?, profile, store::credentials(everyone, &person, &host)?))
        };
        let (user_handle, person, own) = self.server.directory.change(look).await?;
        let challenge = self.challenges.to_add(session, self.server.clock.now()).ok_or(NotDone::Busy)?;
        let algorithms = self.settings.algorithms.iter().map(|algorithm| json!({ "alg": algorithm.number(), "type": "public-key" }));
        let known = |transports: Vec<Transport>| transports.into_iter().filter(|transport| *transport != Transport::Unknown).collect::<Vec<_>>();
        Ok(json!({
            "challenge": challenge,
            "rp": { "name": self.server.name, "id": self.settings.site.host },
            "user": { "id": user_handle, "name": person.handle, "displayName": person.name },
            "pubKeyCredParams": algorithms.collect::<Vec<_>>(),
            "timeout": LIFE.as_millis() as u64,
            "attestation": "none",
            // The browser itself refuses to make a second one on the same device.
            "excludeCredentials": own.into_iter().map(|(id, transports)| json!({ "id": id, "type": "public-key", "transports": known(transports) })).collect::<Vec<_>>(),
            "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
            "extensions": { "credProps": true },
            "hints": [],
        }))
    }

    /// Adds the passkey that the browser had made for the session's latest [`Passkeys::ask_to_add`], under a name of the
    /// person's.
    pub async fn add(&self, session: &str, name: String, made: &Made) -> Result<Info, NotDone> {
        let challenge = self.challenges.take(session, self.server.clock.now()).ok_or(NotDone::NotAskedFor)?;
        let made = ceremony::read_made(&self.settings.site, &challenge, &self.settings.algorithms, made).map_err(NotDone::Refused)?;
        let (session, site, mail) = (session.to_owned(), self.settings.site.clone(), self.server.mail.clone());
        let add = move |everyone: &Everyone<'_>| {
            let person = person(everyone, &session)?;
            if store::of(everyone, &person)?.len() >= store::MOST {
                return Err(NotDone::TooMany);
            }
            // That somebody has it already is said to nobody.
            let added = store::add(everyone, &person, name, made, (&site.origin, &site.host))?.ok_or(NotDone::Refused(Refused::Invalid))?;
            mail.notify(everyone, &person, Notice::PasskeyAdded)?;
            Ok(added)
        };
        self.server.directory.change(add).await.map(|added| self.info(added))
    }

    pub async fn rename(&self, session: &str, id: &str, name: String) -> Result<Info, NotDone> {
        let (session, id) = (session.to_owned(), id.to_owned());
        let rename = move |everyone: &Everyone<'_>| store::rename(everyone, &person(everyone, &session)?, &id, &name)?.ok_or(NotDone::NotThere);
        self.server.directory.change(rename).await.map(|renamed| self.info(renamed))
    }

    /// Any of them can go, also the last one, as the password stays.
    pub async fn remove(&self, session: &str, id: &str) -> Result<(), NotDone> {
        let (session, id, mail) = (session.to_owned(), id.to_owned(), self.server.mail.clone());
        let remove = move |everyone: &Everyone<'_>| {
            let person = person(everyone, &session)?;
            if !store::remove(everyone, &person, &id)? {
                return Err(NotDone::NotThere);
            }
            Ok(mail.notify(everyone, &person, Notice::PasskeyRemoved)?)
        };
        self.server.directory.change(remove).await
    }

    /// What the browser needs to sign somebody in. `cookie` is the one that it has from before. It costs the server
    /// nothing, so anybody may ask as often as they like.
    #[must_use]
    pub fn ask_to_sign_in(&self, cookie: Option<&str>) -> Asked {
        let now = self.server.clock.now();
        let challenge = self.challenges.to_sign_in(cookie, now);
        // No list of passkeys, as nobody has said who they are.
        let options = json!({
            "rpId": self.settings.site.host,
            "challenge": challenge.text,
            "allowCredentials": [],
            "timeout": challenge.ends.0 - now.0,
            "userVerification": "required",
        });
        Asked { options, cookie: self.challenges.cookie(&challenge), ends: challenge.ends }
    }

    /// Signs in whom the passkey belongs to. `cookie` is the one of [`Passkeys::ask_to_sign_in`], which is of no use
    /// after that.
    pub async fn sign_in(&self, cookie: Option<&str>, assertion: &Assertion, from: Client) -> Result<Session, Denied> {
        let now = self.server.clock.now();
        self.tries.take(from, now).map_err(Denied::TooManyTries)?;
        let credential = assertion.credential();
        let tried = (hash(&credential), from);
        self.failures.check(&tried, Some(from), now).map_err(Denied::TooManyFailures)?;
        let _checks = self.checks.try_acquire().map_err(|_| Denied::Busy)?;

        // Without a challenge of the server's own there is nothing to check, and nothing is counted.
        let challenge = cookie.and_then(|cookie| self.challenges.read(cookie, now)).ok_or(Denied::BadPasskey)?;
        let claim = assertion.read(&self.settings.site, &challenge.text).map_err(|_| Denied::BadPasskey)?;

        let passkey = self.server.directory.look(move |everyone| store::of_credential(everyone, &credential)).await?;
        let signed_in = match self.whose(passkey, &claim) {
            Some(passkey) => {
                let (challenges, server, handle) = (self.challenges.clone(), self.server.clone(), assertion.user_handle().map(str::to_owned));
                let begin = move |everyone: &Everyone<'_>| {
                    check(everyone, &passkey, claim.counter, handle.as_deref(), &server.log)?;
                    let session = server.begin_session(everyone, &passkey.person, Way::Passkey)?.ok_or(Denied::BadPasskey)?;
                    store::used(everyone, &passkey.id, claim.counter, claim.synced)?;
                    // Last, so that of two answers to one challenge the first that is right signs in.
                    if challenges.use_up(&challenge, everyone.now()) { Ok(session) } else { Err(Denied::BadPasskey) }
                };
                self.server.directory.change(begin).await
            }
            None => Err(Denied::BadPasskey),
        };
        match &signed_in {
            Ok(_) => self.failures.clear(&tried),
            Err(Denied::BadPasskey) => {
                self.failures.fail(tried, Some(from), now);
                self.server.refused(None, Way::Passkey);
            }
            Err(_) => {}
        }
        signed_in
    }

    /// The passkey, if it fits this server and the claim is signed with it. One signature is checked in any case.
    fn whose(&self, passkey: Option<Passkey>, claim: &Claim) -> Option<Passkey> {
        let fitting = passkey.filter(|passkey| self.problem(passkey).is_none());
        let key = fitting.as_ref().and_then(|passkey| PublicKey::read(&passkey.key).ok());
        let holds = claim.holds(key.as_ref().unwrap_or(&self.stand_in));
        fitting.filter(|_| holds && key.is_some())
    }

    fn problem(&self, passkey: &Passkey) -> Option<Problem> {
        if passkey.host != self.settings.site.host {
            return Some(Problem::Address);
        }
        let is_accepted = self.settings.algorithms.iter().any(|algorithm| algorithm.number() == passkey.algorithm);
        (!is_accepted).then_some(Problem::Algorithm)
    }

    fn info(&self, passkey: Passkey) -> Info {
        let problem = self.problem(&passkey);
        Info {
            id: passkey.id,
            name: passkey.name,
            created_at: passkey.created_at,
            last_used_at: passkey.last_used_at,
            synced: passkey.synced,
            made_for: passkey.host,
            algorithm: Algorithm::of(passkey.algorithm).map_or_else(|| format!("COSE {}", passkey.algorithm), |algorithm| algorithm.name().to_owned()),
            fits: problem.is_none(),
            problem,
        }
    }

    fn host(&self) -> String {
        self.settings.site.host.clone()
    }
}

/// Whom a session signs in, also while it acts for a page account.
fn person(everyone: &Everyone<'_>, session: &str) -> Result<String, NotDone> {
    Ok(everyone.acts(session)?.ok_or(NotDone::SignedOut)?.person)
}

/// Whether what the device says besides its signature is right, too, at the moment the session begins.
fn check(everyone: &Everyone<'_>, passkey: &Passkey, counter: u32, user_handle: Option<&str>, log: &Log) -> Result<(), Denied> {
    let stored = store::counter(everyone, &passkey.id)?.ok_or(Denied::BadPasskey)?;
    // Devices that count at all count on. Otherwise there may be a copy of this one.
    if (counter > 0 || stored > 0) && counter <= stored {
        log.warn("passkeys.counter-back", &[("account", &passkey.person), ("passkey", &passkey.id), ("stored", &stored), ("sent", &counter)]);
        return Err(Denied::BadPasskey);
    }
    if user_handle.is_some() && store::user_handle(everyone, &passkey.person)?.as_deref() != user_handle {
        return Err(Denied::BadPasskey);
    }
    Ok(())
}
