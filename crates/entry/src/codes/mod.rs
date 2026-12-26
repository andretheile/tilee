//! Proving with a code that an e-mail address is one's own.
//!
//! Somebody claims an address, and the eight digits that it is sent prove it. All of it is in memory alone, so that a
//! restart ends it. A claim belongs to the browser that made it, or to the session: a code is of no use anywhere else.
//!
//! **Nobody learns here whether an address has an account.** Every claim is checked, counted, answered and queued as a
//! mail in the same way, and where an address gets no code, whatever is typed is wrong. Somebody who signs up with an address
//! that has an account already is told so by the mail alone.

mod challenge;
mod limits;

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::extract::State;
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{AppendHeaders, Json};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_kit::clients::Client;
use tilee_kit::limits::Asker;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::typed::{Body, Done, get, post};
use tilee_kit::{Answer, Cookie, Deleting, Everyone, Refusal, Routes, Time, Who};
use tilee_mail::{CodeFor, Posted};
use tilee_rules::Language;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::Purpose;
use tilee_storage::State as Standing;

use crate::entry::{Entry, FromOutside, WithCookies, address_of, language_of};
use crate::joining::Joining;
use crate::store::ways_in;
use challenge::{Challenge, Gets, LIFE};
use limits::Limits;

pub(crate) use challenge::{Claim, Shown, Wants, Whose};

const BODY: usize = 16 * 1024;
/// How many claims there are at once.
const MOST: usize = 10_000;
/// The longest thing that is taken for a code.
const LONGEST: usize = 64;

pub(crate) struct Codes {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    cookie: Cookie,
    claimed: Mutex<Claimed>,
    limits: Limits,
}

type Claimed = HashMap<Holder, Challenge>;

/// Whose a claim is: a browser's, which has a secret for it in a cookie, or a session's.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Holder {
    Browser(String),
    Session(Arc<str>),
}

impl Asker for Holder {}

/// An address that was proven, and until when that holds.
#[derive(Clone, Debug)]
pub(crate) struct Proven {
    pub claim: Claim,
    pub holder: Holder,
    ends: Time,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(rename = "CodeWanted", !default)]
struct Asked {
    #[schemars(with = "WantedFor")]
    purpose: Value,
    #[schemars(with = "String")]
    address: Value,
    #[schemars(default, with = "Language")]
    language: Value,
    /// The code of an invitation, for an account.
    #[schemars(default, with = "String")]
    invite: Value,
}

/// What somebody wants a code for who is not signed in.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
#[schemars(inline)]
enum WantedFor {
    SignUp,
    Reset,
}

/// A code is on its way, as far as anybody is told.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CodeStarted")]
struct Started {
    purpose: Purpose,
    address: String,
    expires_at: Time,
    /// Null when it is not sent again.
    resend_at: Option<Time>,
    sends_left: u32,
}

/// It is on its way once more.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "CodeResent")]
pub(crate) struct Resent {
    resend_at: Option<Time>,
    sends_left: u32,
}

/// It was the right one.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "CodeVerified")]
struct Verified {
    purpose: Purpose,
    address: String,
    /// Of the account, or the only one that the invitation is for.
    handle: Option<String>,
}

/// What is sent with a code: `{"code":"1234 5678"}`.
#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "CodeTyped")]
pub(crate) struct Typed {
    code: String,
}

impl Codes {
    pub fn new(entry: &Arc<Entry>, joining: &Arc<Joining>) -> Arc<Self> {
        let kit = &entry.kit;
        let cookie = Cookie::new("board_code", &kit.settings).strict();
        let codes = Arc::new(Self { entry: Arc::clone(entry), joining: Arc::clone(joining), cookie, claimed: Mutex::default(), limits: Limits::new() });
        let hears = Arc::downgrade(&codes);
        kit.on(move |Deleting { account }: &Deleting| {
            let Some(codes) = hears.upgrade() else { return };
            codes.claimed().retain(|_, challenge| challenge.claim.whose().is_none_or(|whose| whose.person != *account));
            codes.limits.forget(account);
        });
        codes
    }

    /// `/api/codes`: for somebody who is not signed in.
    pub fn routes(self: &Arc<Self>) -> Routes {
        let state = || Arc::clone(self);
        Routes::new()
            .at("/api/codes", Who::ANYBODY, post(Self::ask).with_state(state()))
            .at("/api/codes/current", Who::ANYBODY, get(Self::show).delete(Self::give_up).with_state(state()))
            .at("/api/codes/current/resend", Who::ANYBODY, post(Self::ask_again).with_state(state()))
            .at("/api/codes/current/verify", Who::ANYBODY, post(Self::prove).with_state(state()))
    }

    async fn ask(State(this): State<Arc<Self>>, _: FromOutside, from: Client, headers: HeaderMap, sent: Body<Asked>) -> Answer<(StatusCode, WithCookies<Json<Started>>)> {
        this.can_be_sent()?;
        let Asked { purpose, address, language, invite } = sent.json(BODY).await?;
        let signs_up = match purpose.as_str() {
            Some("signup") => true,
            Some("reset") => false,
            _ => return Err(Refusal::invalid("invalid_purpose", "purpose is \"signup\" or \"reset\"")),
        };
        let (address, language) = (address_of(&address)?, language_of(&language)?.unwrap_or_default());
        let invite = invite.as_str().filter(|code| !code.is_empty()).map(hash);
        let (secret, joining) = (random_secret(), Arc::clone(&this.joining));
        let claim = move |everyone: &Everyone<'_>| {
            let wants = if signs_up {
                let invite = joining.admits(everyone, invite.as_deref())?;
                if invite.is_none() {
                    joining.count(everyone, &address, from)?;
                }
                Wants::Account { invite, gets: gets(everyone, &address)? }
            } else {
                Wants::NewPassword(whose(everyone, &address)?)
            };
            Ok(Claim { wants, address, language })
        };
        let shown = this.send(Holder::Browser(hash(&secret)), from, claim).await?;
        // A browser has one at a time.
        if let Ok(earlier) = this.of_browser(&headers) {
            this.claimed().remove(&earlier);
        }
        let Shown { purpose, address, expires_at, resend_at, sends_left, .. } = shown;
        let started = Started { purpose, address, expires_at, resend_at, sends_left };
        Ok((StatusCode::ACCEPTED, (AppendHeaders(vec![(SET_COOKIE, this.cookie.keep(&secret, LIFE))]), Json(started))))
    }

    async fn show(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap) -> Answer<Json<Shown>> {
        let holder = this.of_browser(&headers)?;
        let shown = this.claimed().get(&holder).map(Challenge::shown);
        shown.map(Json).ok_or_else(no_challenge)
    }

    async fn give_up(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap) -> Answer<WithCookies<Json<Done>>> {
        if let Ok(holder) = this.of_browser(&headers) {
            this.claimed().remove(&holder);
        }
        Ok((AppendHeaders(vec![this.forget()]), Json(Done::IT_IS)))
    }

    async fn ask_again(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap) -> Answer<(StatusCode, Json<Resent>)> {
        this.send_again(this.of_browser(&headers)?).await
    }

    async fn prove(State(this): State<Arc<Self>>, _: FromOutside, from: Client, headers: HeaderMap, sent: Body<Typed>) -> Answer<WithCookies<Json<Verified>>> {
        let typed = sent.json(BODY).await?;
        let Proven { claim, ends, .. } = this.check(this.of_browser(&headers)?, &typed, from)?;
        // It holds for a while from now on, and so does the cookie.
        let left = Duration::from_millis((ends.0 - this.entry.kit.clock.now().0).max(0).unsigned_abs());
        let cookie = this.cookie.keep(this.cookie.of(&headers).unwrap_or_default(), left);
        let verified = Verified { purpose: claim.purpose(), address: claim.address.to_string(), handle: claim.handle().map(str::to_owned) };
        Ok((AppendHeaders(vec![(SET_COOKIE, cookie)]), Json(verified)))
    }

    /// Refuses on a server that sends no mail.
    pub(crate) fn can_be_sent(&self) -> Answer<()> {
        let is_off = || Refusal::conflict("codes_off", "this server sends no mail, so no code can be sent (mail is not set up)");
        self.entry.post.is_set_up().then_some(()).ok_or_else(is_off)
    }

    /// Sends a code for what `claim` finds to be claimed, in the place of what the holder claimed before. `claim` refuses
    /// what may not be claimed, in the words of its route.
    pub async fn send(self: &Arc<Self>, holder: Holder, from: Client, claim: impl FnOnce(&Everyone<'_>) -> Answer<Claim> + Send + 'static) -> Answer<Shown> {
        let this = Arc::clone(self);
        // All of it is one step, so that no two take the last one that a limit leaves.
        let send = self.entry.kit.change_all(move |everyone| {
            let (now, from) = (everyone.now(), Some(from));
            let claim = claim(everyone)?;
            this.limits.check(&claim, from, now)?;
            let mut claimed = this.claimed();
            claimed.retain(|_, challenge| now < challenge.ends());
            if claimed.len() >= MOST {
                let message = "too many codes are waiting to be typed right now; try again in a few minutes";
                return Err(Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "busy", message));
            }
            let challenge = Challenge::new(claim, now);
            this.post(everyone, &challenge)?;
            this.limits.count(&challenge.claim, from, now);
            this.say("codes.started", &challenge.claim, &[]);
            let shown = challenge.shown();
            claimed.insert(holder, challenge);
            Ok(shown)
        });
        send.await
    }

    /// Sends the same once more.
    pub(crate) async fn send_again(self: &Arc<Self>, holder: Holder) -> Answer<(StatusCode, Json<Resent>)> {
        let this = Arc::clone(self);
        let send = self.entry.kit.change_all(move |everyone| {
            let now = everyone.now();
            let mut claimed = this.claimed();
            let challenge = live(&mut claimed, &holder, now)?;
            challenge.may_be_sent(now)?;
            if let Some(invite) = challenge.claim.invite() {
                this.joining.admits(everyone, Some(&invite.code))?;
            }
            this.limits.check(&challenge.claim, None, now)?;
            this.post(everyone, challenge)?;
            challenge.was_sent(now);
            this.limits.count(&challenge.claim, None, now);
            this.say("codes.resent", &challenge.claim, &[]);
            Ok(challenge.shown())
        });
        let Shown { resend_at, sends_left, .. } = send.await?;
        Ok((StatusCode::ACCEPTED, Json(Resent { resend_at, sends_left })))
    }

    /// Whether what somebody typed is the code of what they claimed.
    pub fn check(&self, holder: Holder, Typed { code }: &Typed, from: Client) -> Answer<Proven> {
        if code.len() > LONGEST {
            return Err(Refusal::invalid("invalid_body", "send { \"code\": \"<the 8 digits from the e-mail>\" }"));
        }
        let now = self.entry.kit.clock.now();
        let mut claimed = self.claimed();
        let challenge = live(&mut claimed, &holder, now)?;
        challenge.may_be_typed(now)?;
        // Only a try that could have been right counts. Otherwise a code of no use would do to use up other people's.
        self.limits.take_try(from, now)?;
        if let Err(left) = challenge.is_typed(code, now) {
            self.say("codes.wrong", &challenge.claim, &[("left", &left)]);
            if left == 0 {
                self.say("codes.expired", &challenge.claim, &[("by", &"tries")]);
            }
            return Err(Refusal::invalid("wrong_code", "that code is not right").beside("triesLeft", left));
        }
        self.say("codes.verified", &challenge.claim, &[]);
        Ok(Proven { claim: challenge.claim.clone(), holder, ends: challenge.ends() })
    }

    /// What the browser that asks has proven.
    pub fn proven(&self, headers: &HeaderMap) -> Answer<Proven> {
        let holder = self.of_browser(headers)?;
        let claimed = self.claimed();
        let challenge = claimed.get(&holder).filter(|challenge| challenge.is_proven()).ok_or_else(no_challenge)?;
        Ok(Proven { claim: challenge.claim.clone(), ends: challenge.ends(), holder })
    }

    /// Ends what was proven, for the one thing that it was proven for. False when something else was done with it already.
    pub(crate) fn use_up(&self, proven: &Proven) -> bool {
        self.claimed().remove(&proven.holder).is_some()
    }

    /// Ends whatever was asked for with an invitation, which was withdrawn.
    pub(crate) fn end_invitation(&self, id: &str) {
        self.claimed().retain(|_, challenge| challenge.claim.invite().is_none_or(|invite| *invite.id != *id));
        self.limits.forget(&id.into());
    }

    /// Has the browser forget what it proved, with the answer to what it did with it.
    pub fn forget(&self) -> (HeaderName, HeaderValue) {
        (SET_COOKIE, self.cookie.forget())
    }

    /// The claim of the browser that asks. If that has ended, the browser forgets it.
    fn of_browser(&self, headers: &HeaderMap) -> Answer<Holder> {
        let holder = Holder::Browser(hash(self.cookie.of(headers).ok_or_else(no_challenge)?));
        let is_there = live(&mut self.claimed(), &holder, self.entry.kit.clock.now()).is_ok();
        is_there.then_some(holder).ok_or_else(|| no_challenge().header(SET_COOKIE, self.cookie.forget()))
    }

    /// Hands over the mail, or that there is none.
    fn post(&self, everyone: &Everyone<'_>, challenge: &Challenge) -> Answer<()> {
        let Claim { wants, address, language } = &challenge.claim;
        let what = match wants {
            Wants::NewPassword(_) => CodeFor::NewPassword,
            Wants::Account { invite: None, .. } => CodeFor::OpenSignUp,
            Wants::Account { .. } | Wants::Address(_) => CodeFor::Known,
        };
        match self.entry.post.answer(everyone, address, *language, what, challenge.mail().as_ref())? {
            Posted::Yes => Ok(()),
            Posted::Full(wait) => {
                let minutes = wait.minutes();
                let message = format!("as many codes were asked for as this server sends in an hour; try again in {minutes} minutes");
                Err(Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_mails", message).beside("minutes", minutes).retry_after(wait))
            }
            Posted::NoAddress | Posted::NotNow => {
                Err(Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "mail_unavailable", "no e-mail can be sent right now; try again in a few minutes"))
            }
        }
    }

    fn say(&self, event: &str, claim: &Claim, more: &[(&str, &dyn Display)]) {
        let (purpose, reference) = (claim.purpose(), self.entry.post.reference(&claim.address));
        let fields: [(&str, &dyn Display); 2] = [("purpose", &purpose), ("ref", &reference)];
        self.entry.kit.log.info(event, &[&fields, more].concat());
    }

    fn claimed(&self) -> MutexGuard<'_, Claimed> {
        self.claimed.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// What a holder claims, as long as there is anything to say of it.
fn live<'a>(claimed: &'a mut Claimed, holder: &Holder, now: Time) -> Answer<&'a mut Challenge> {
    claimed.get_mut(holder).filter(|challenge| now < challenge.ends()).ok_or_else(no_challenge)
}

/// Whose account has an address, if they may sign in to it. The same is asked whatever is found, so that the time it takes
/// tells nothing.
fn whose(everyone: &Everyone<'_>, address: &EmailAddress) -> Answer<Option<Whose>> {
    let person = ways_in::person_at(everyone, &address.lookup())?.unwrap_or_default();
    let (state, account) = (everyone.state(&person)?, everyone.account(&person)?);
    Ok(account.filter(|_| state == Standing::Served).map(|account| Whose { person: person.into(), handle: account.handle }))
}

/// What an address gets for somebody who wants an account with it. Whoever is suspended learns nothing.
fn gets(everyone: &Everyone<'_>, address: &EmailAddress) -> Answer<Gets> {
    let person = ways_in::person_at(everyone, &address.lookup())?;
    let state = everyone.state(person.as_deref().unwrap_or_default())?;
    Ok(match (person, state) {
        (None, _) => Gets::Code,
        (Some(_), Standing::Suspended) => Gets::Nothing,
        (Some(_), _) => Gets::Word,
    })
}

pub(crate) fn no_challenge() -> Refusal {
    Refusal::missing("no_challenge", "there is no code for this page: it ended, it was asked for in another browser, or more than an hour ago")
}
