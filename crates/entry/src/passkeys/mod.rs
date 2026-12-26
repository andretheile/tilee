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
mod operating;
mod settings;
mod store;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{AppendHeaders, Json};
use axum::routing::any;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::clients::Client;
use tilee_kit::limits::{Failures, Rate};
use tilee_kit::secrets::hash;
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{Body, Done, get, patch, post};
use tilee_kit::{Answer, Asks, Confirmed, Cookie, Everyone, Place, Refusal, Routes, Time, Who, WithPassword};
use tilee_rules::mails::{Mail, Report};
use tilee_rules::own_words;
use tokio::sync::Semaphore;

use crate::entry::{Entry, FromPage, Person, SignedIn, Way, WithCookies, busy, too_many};
use ceremony::{Assertion, Claim, Made, Refused};
use challenges::{Challenges, LIFE};
use cose::PublicKey;
pub(crate) use operating::commands;
use settings::{Problem, Settings};
use store::{Passkey, Transport};

const WINDOW: Duration = Duration::from_secs(15 * 60);
/// What a client may try within the window, and how often it may fail with one credential. A password has limits of its
/// own, so that neither uses up the other's.
const TRIES: usize = 30;
const FAILURES: usize = 5;
/// How many are checked at once.
const CHECKS: usize = 4;
/// The largest key and its signature fit well.
const BODY: usize = 64 * 1024;

/// The passkeys of a server that has them.
struct Passkeys {
    entry: Arc<Entry>,
    settings: Settings,
    challenges: Challenges,
    /// Ties what a browser was asked to that browser.
    cookie: Cookie,
    stand_in: PublicKey,
    tries: Rate<Client>,
    failures: Failures<(String, Client)>,
    checks: Semaphore,
}

/// One of a person's, as the page gets it.
#[derive(Clone, Debug, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PasskeyInfo")]
struct Info {
    id: String,
    /// The person's own words.
    name: String,
    created_at: Time,
    last_used_at: Option<Time>,
    /// The device says that it is on others of the person's too.
    synced: bool,
    /// The address of the server that it belongs to.
    made_for: String,
    /// Its name, as `PASSKEY_ALGORITHMS` has it.
    algorithm: String,
    /// Whether it signs in now; if not, `problem` says why.
    fits: bool,
    problem: Option<Problem>,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Passkeys")]
struct Own {
    passkeys: Vec<Info>,
    /// So many at most.
    max: usize,
    /// What a new one is made for.
    address: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "OnePasskey")]
struct One {
    passkey: Info,
}

/// What the browser is asked to do, in the words of Web Authentication.
type Options = BTreeMap<String, Value>;

/// For a new passkey.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "PasskeyWanted")]
struct ToAdd {
    #[schemars(with = "Options")]
    options: Value,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "PasskeyAsked")]
struct ToSignIn {
    #[schemars(with = "Options")]
    options: Value,
    /// Whoever answers later is asked anew.
    expires_at: Time,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "NewPasskey")]
struct New {
    name: String,
    /// What the browser gave, in the words of Web Authentication.
    #[schemars(with = "Value")]
    response: Made,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "PasskeyName")]
struct Name {
    name: String,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "PasskeyAnswer")]
struct Answered {
    #[schemars(with = "Value")]
    response: Assertion,
}

/// A person's own passkeys, and signing in with one. On a server without passkeys all of it says so.
pub(crate) fn routes(entry: &Arc<Entry>, env: &Env) -> Result<Routes, Wrong> {
    const OWN: &str = "/api/passkeys";
    const ASK_TO_ADD: &str = "/api/passkeys/registration";
    const ONE: &str = "/api/passkeys/{id}";
    const ASK_TO_SIGN_IN: &str = "/api/signin/passkey/options";
    const SIGN_IN: &str = "/api/signin/passkey";
    let kit = &entry.kit;
    let Some(settings) = Settings::read(env, &kit.settings.origin)? else {
        if env.get(settings::ALGORITHMS).is_some() {
            kit.log.info("passkeys.off", &[("ignored", &settings::ALGORITHMS)]);
        }
        let off = async || Refusal::missing("passkeys_off", "this server offers no passkeys (PASSKEYS is off)");
        let own = [OWN, ASK_TO_ADD, ONE].map(|path| (path, Who::PERSON));
        let paths = own.into_iter().chain([ASK_TO_SIGN_IN, SIGN_IN].map(|path| (path, Who::ANYBODY)));
        return Ok(paths.fold(Routes::new(), |routes, (path, who)| routes.at(path, who, any(off))));
    };
    kit.offers("passkeys");
    let passkeys = Arc::new(Passkeys {
        entry: Arc::clone(entry),
        challenges: Challenges::new(&kit.secret),
        cookie: Cookie::new("board_passkey", &kit.settings).strict(),
        settings,
        stand_in: PublicKey::nobodys(),
        tries: Rate::new(TRIES, WINDOW),
        // Nobody guesses a passkey. So when there is no room it forgets, and refuses nobody because of others.
        failures: Failures::new(FAILURES, WINDOW).room_for(50_000).forgetting(),
        checks: Semaphore::new(CHECKS),
    });
    let starts = Arc::clone(&passkeys);
    kit.work.begin(async move { starts.note_address().await });
    let state = || Arc::clone(&passkeys);
    Ok(Routes::new()
        .at(OWN, Who::PERSON, get(Passkeys::own).post(Passkeys::add).with_state(state()))
        .at(ASK_TO_ADD, Who::PERSON, post(Passkeys::ask_to_add).with_state(state()))
        .at(ONE, Who::PERSON, patch(Passkeys::rename).delete(Passkeys::remove).with_state(state()))
        .at(ASK_TO_SIGN_IN, Who::ANYBODY, post(Passkeys::ask_to_sign_in).with_state(state()))
        .at(SIGN_IN, Who::ANYBODY, post(Passkeys::sign_in).with_state(state())))
}

impl Passkeys {
    /// Notes the address of this server, once at its start. The first time it has another one than before, whoever runs
    /// it is told that the passkeys made for the old one sign nobody in any more; the log says so each time.
    async fn note_address(&self) {
        let (kit, host, post) = (&self.entry.kit, self.settings.site.host.clone(), self.entry.post.clone());
        let look = kit.change_all(move |everyone| {
            let (last, others) = (store::note_host(everyone, &host)?, store::of_other_hosts(everyone, &host)?);
            let old = last.filter(|last| *last != host);
            if let (Some(from), false) = (&old, others.is_empty()) {
                let passkeys = others.iter().map(|(_, passkeys, _)| u64::from(*passkeys)).sum();
                let accounts = store::accounts_of_other_hosts(everyone, &host)?.into();
                post.report(everyone, &Report::PasskeysMoved { from, to: &host, passkeys, accounts })?;
            }
            Ok((old, others))
        });
        let host = &self.settings.site.host;
        match look.await {
            Ok((old, others)) => {
                if let Some(old) = old {
                    kit.log.warn("passkeys.address-changed", &[("from", &old), ("to", host)]);
                }
                for (address, passkeys, accounts) in &others {
                    kit.log.warn("passkeys.other-address", &[("address", address), ("passkeys", passkeys), ("accounts", accounts), ("signing-in-under", host)]);
                }
            }
            Err(error) => kit.log.warn("passkeys.address-not-noted", &[("error", &error)]),
        }
    }

    async fn own(State(this): State<Arc<Self>>, person: Person) -> Answer<Json<Own>> {
        let own = this.entry.kit.look_at_all(move |everyone| Ok(store::of(everyone, &person.id)?)).await?;
        let passkeys = own.into_iter().map(|passkey| this.info(passkey)).collect();
        Ok(Json(Own { passkeys, max: store::MOST, address: this.settings.site.host.clone() }))
    }

    /// What the browser needs to have a passkey made, for a person who gives their password again.
    async fn ask_to_add(State(this): State<Arc<Self>>, person: Person, asks: Asks, sent: Body<WithPassword>) -> Answer<(Confirmed, Json<ToAdd>)> {
        let WithPassword { password } = sent.json(BODY).await?;
        let confirmed = this.entry.kit.confirm(asks, password, Place::Passkeys).await?;
        let (session, host) = (Arc::clone(&person.session), this.settings.site.host.clone());
        let look = this.entry.kit.change_all(move |everyone| {
            // It may have ended while the password was checked.
            person.still(everyone)?;
            has_room(everyone, &person.id)?;
            let profile = everyone.account(&person.id)?.ok_or_else(|| Refusal::unknown("not_signed_in", "sign in first"))?;
            Ok((store::user_handle_for_new(everyone, &person.id)?, profile, store::credentials(everyone, &person.id, &host)?))
        });
        let (user_handle, profile, own) = look.await?;
        let challenge = this.challenges.to_add(&session, this.entry.kit.clock.now());
        let challenge = challenge.ok_or_else(|| busy("too many passkeys are being added right now; try again in a minute"))?;
        let algorithms = this.settings.algorithms.iter().map(|algorithm| json!({ "alg": algorithm.number(), "type": "public-key" }));
        let known = |transports: Vec<Transport>| transports.into_iter().filter(|transport| *transport != Transport::Unknown).collect::<Vec<_>>();
        let options = json!({
            "challenge": challenge,
            "rp": { "name": this.entry.kit.settings.name, "id": this.settings.site.host },
            "user": { "id": user_handle, "name": profile.handle, "displayName": profile.name },
            "pubKeyCredParams": algorithms.collect::<Vec<_>>(),
            "timeout": LIFE.as_millis() as u64,
            "attestation": "none",
            // The browser itself refuses to make a second one on the same device.
            "excludeCredentials": own.into_iter().map(|(id, transports)| json!({ "id": id, "type": "public-key", "transports": known(transports) })).collect::<Vec<_>>(),
            "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
            "extensions": { "credProps": true },
            "hints": [],
        });
        Ok((confirmed, Json(ToAdd { options })))
    }

    /// Adds the passkey that the browser had made for what the session asked last, under a name of the person's.
    async fn add(State(this): State<Arc<Self>>, person: Person, sent: Body<New>) -> Answer<(StatusCode, Json<One>)> {
        let New { name, response } = sent.json(BODY).await?;
        let name = name_of(&name)?;
        let not_asked = || Refusal::missing("no_challenge", "this passkey was not asked for in this session, or more than 5 minutes ago; start again");
        let challenge = this.challenges.take(&person.session, this.entry.kit.clock.now()).ok_or_else(not_asked)?;
        let made = ceremony::read_made(&this.settings.site, &challenge, &this.settings.algorithms, &response)?;
        let (entry, site) = (Arc::clone(&this.entry), this.settings.site.clone());
        let add = this.entry.kit.change_all(move |everyone| {
            person.still(everyone)?;
            has_room(everyone, &person.id)?;
            // That somebody has it already is said to nobody.
            let added = store::add(everyone, &person.id, name, made, (&site.origin, &site.host))?.ok_or(Refused::Invalid)?;
            entry.tell(everyone, &person.id, |handle| Mail::PasskeyAdded { handle })?;
            Ok(added)
        });
        Ok((StatusCode::CREATED, Json(One { passkey: this.info(add.await?) })))
    }

    async fn rename(State(this): State<Arc<Self>>, person: Person, Path(id): Path<String>, sent: Body<Name>) -> Answer<Json<One>> {
        let Name { name } = sent.json(BODY).await?;
        let name = name_of(&name)?;
        let rename = this.entry.kit.change_all(move |everyone| {
            person.still(everyone)?;
            store::rename(everyone, &person.id, &id, &name)?.ok_or_else(no_such)
        });
        Ok(Json(One { passkey: this.info(rename.await?) }))
    }

    /// Any of them can go, also the last one, as the password stays.
    async fn remove(State(this): State<Arc<Self>>, person: Person, Path(id): Path<String>) -> Answer<Json<Done>> {
        let entry = Arc::clone(&this.entry);
        let remove = this.entry.kit.change_all(move |everyone| {
            person.still(everyone)?;
            if !store::remove(everyone, &person.id, &id)? {
                return Err(no_such());
            }
            entry.tell(everyone, &person.id, |handle| Mail::PasskeyRemoved { handle })
        });
        remove.await.map(|()| Json(Done::IT_IS))
    }

    /// What the browser needs to sign somebody in. It costs the server nothing, so anybody may ask as often as they like.
    async fn ask_to_sign_in(State(this): State<Arc<Self>>, _: FromPage, headers: HeaderMap) -> Answer<WithCookies<Json<ToSignIn>>> {
        let now = this.entry.kit.clock.now();
        let challenge = this.challenges.to_sign_in(this.cookie.of(&headers), now);
        let left = challenge.ends.0 - now.0;
        // No list of passkeys, as nobody has said who they are.
        let options = json!({
            "rpId": this.settings.site.host,
            "challenge": challenge.text,
            "allowCredentials": [],
            "timeout": left,
            "userVerification": "required",
        });
        let cookie = this.cookie.keep(&this.challenges.cookie(&challenge), Duration::from_millis(left.unsigned_abs()));
        Ok((AppendHeaders(vec![(SET_COOKIE, cookie)]), Json(ToSignIn { options, expires_at: challenge.ends })))
    }

    /// Signs in whom the passkey belongs to.
    async fn sign_in(State(this): State<Arc<Self>>, _: FromPage, from: Client, headers: HeaderMap, sent: Body<Answered>) -> Answer<WithCookies<SignedIn>> {
        let Answered { response } = sent.json(BODY).await?;
        let signed_in = this.check(this.cookie.of(&headers), &response, from).await?;
        // What it was asked is of no use any more.
        Ok((AppendHeaders(vec![(SET_COOKIE, this.cookie.forget())]), signed_in))
    }

    async fn check(self: &Arc<Self>, cookie: Option<&str>, assertion: &Assertion, from: Client) -> Answer<SignedIn> {
        let kit = &self.entry.kit;
        let now = kit.clock.now();
        // Whoever comes when there is no room has not tried, and tries again in a moment.
        let _checking = self.checks.try_acquire().map_err(|_| busy("other passkeys are being checked right now; try again in a moment"))?;
        self.tries.take(from, now).map_err(|wait| too_many(wait, "too many sign-in attempts from your address; try again in 15 minutes"))?;
        let credential = assertion.credential();
        let tried = (hash(&credential), from);
        self.failures.check(&tried, Some(from), now).map_err(|wait| too_many(wait, "too many failed sign-ins; try again in 15 minutes"))?;

        // Without a challenge of the server's own there is nothing to check, and nothing is counted.
        let challenge = cookie.and_then(|cookie| self.challenges.read(cookie, now)).ok_or_else(bad_passkey)?;
        let claim = assertion.read(&self.settings.site, &challenge.text).map_err(|_| bad_passkey())?;

        let passkey = kit.look_at_all(move |everyone| Ok(store::of_credential(everyone, &credential)?)).await?;
        let signed_in = match self.whose(passkey, &claim) {
            Some(passkey) => {
                let (this, handle) = (Arc::clone(self), assertion.user_handle().map(str::to_owned));
                let begin = kit.change_all(move |everyone| {
                    is_right(&this.entry, everyone, &passkey, claim.counter, handle.as_deref())?;
                    let session = this.entry.begin_session(everyone, &passkey.person, Way::Passkey)?.ok_or_else(bad_passkey)?;
                    store::used(everyone, &passkey.id, claim.counter, claim.synced)?;
                    // Last, so that of two answers to one challenge the first that is right signs in.
                    if this.challenges.use_up(&challenge, everyone.now()) { Ok(session) } else { Err(bad_passkey()) }
                });
                begin.await
            }
            None => Err(bad_passkey()),
        };
        match &signed_in {
            Ok(_) => self.failures.clear(&tried),
            Err(refusal) if refusal.code() == BAD_PASSKEY => {
                self.failures.fail(tried, Some(from), now);
                self.entry.refused(None, Way::Passkey);
            }
            Err(_) => {}
        }
        signed_in
    }

    /// The passkey, if it fits this server and the claim is signed with it. One signature is checked in any case.
    fn whose(&self, passkey: Option<Passkey>, claim: &Claim) -> Option<Passkey> {
        let fitting = passkey.filter(|passkey| self.settings.problem(passkey).is_none());
        let key = fitting.as_ref().and_then(|passkey| PublicKey::read(&passkey.key).ok());
        let holds = claim.holds(key.as_ref().unwrap_or(&self.stand_in));
        fitting.filter(|_| holds && key.is_some())
    }

    fn info(&self, passkey: Passkey) -> Info {
        let (problem, algorithm) = (self.settings.problem(&passkey), passkey.algorithm_name());
        Info {
            id: passkey.id,
            name: passkey.name,
            created_at: passkey.created_at,
            last_used_at: passkey.last_used_at,
            synced: passkey.synced,
            made_for: passkey.host,
            algorithm,
            fits: problem.is_none(),
            problem,
        }
    }
}

/// Whether what the device says besides its signature is right, too, at the moment the session begins.
fn is_right(entry: &Entry, everyone: &Everyone<'_>, passkey: &Passkey, counter: u32, user_handle: Option<&str>) -> Answer<()> {
    let stored = store::counter(everyone, &passkey.id)?.ok_or_else(bad_passkey)?;
    // Devices that count at all count on. Otherwise there may be a copy of this one.
    if (counter > 0 || stored > 0) && counter <= stored {
        let account = everyone.account(&passkey.person)?.map_or_else(String::new, |person| format!("@{}", person.handle));
        entry.kit.log.warn("passkeys.counter-back", &[("account", &account), ("passkey", &passkey.id), ("stored", &stored), ("sent", &counter)]);
        return Err(bad_passkey());
    }
    if user_handle.is_some() && store::user_handle(everyone, &passkey.person)?.as_deref() != user_handle {
        return Err(bad_passkey());
    }
    Ok(())
}

fn has_room(everyone: &Everyone<'_>, person: &str) -> Answer<()> {
    if store::of(everyone, person)?.len() < store::MOST {
        return Ok(());
    }
    Err(Refusal::conflict("too_many_passkeys", format!("an account has at most {} passkeys; remove one first", store::MOST)))
}

fn name_of(typed: &str) -> Answer<String> {
    own_words::passkey(typed).map_err(|unfit| Refusal::invalid("invalid_name", unfit.to_string()))
}

const BAD_PASSKEY: &str = "bad_passkey";

/// Whatever it was that did not sign anybody in.
fn bad_passkey() -> Refusal {
    Refusal::unknown(BAD_PASSKEY, "this passkey did not sign you in; try again, or sign in with your password")
}

fn no_such() -> Refusal {
    Refusal::missing("not_found", "there is no such passkey")
}

/// Never in the words of what read it.
impl From<Refused> for Refusal {
    fn from(refused: Refused) -> Self {
        let message = match refused {
            Refused::NotVerified => "the device did not check that it is you (a fingerprint, a face or a PIN); a passkey here needs that every time",
            Refused::NotDiscoverable => "the device made a passkey that it cannot find by itself; a passkey here must be one that signs in without a name",
            Refused::Algorithm => "the device uses a kind of signature that this server does not accept",
            Refused::KeySize => "the device made an RSA key of a size this server does not accept (2048 to 4096 bits)",
            Refused::Attestation => "the device sent an attestation that this server did not ask for",
            Refused::Invalid => "this passkey could not be added; try again",
        };
        Self::invalid("passkey_refused", message).beside("reason", refused)
    }
}
