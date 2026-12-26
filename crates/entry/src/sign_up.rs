//! Making an account in the browser. With mail, somebody proves an address first ([`crate::codes`]) and then chooses who
//! they are here. On a server without mail, an invitation alone does. Whoever comes from an identity provider
//! ([`crate::identities`]) needs no password, and no code either if the provider proves an address.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{AppendHeaders, Json};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tilee_boards::Boards;
use tilee_kit::clients::Client;
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::secrets::hash;
use tilee_kit::typed::{Body, get, post};
use tilee_kit::{Answer, Password, Refusal, Routes, Who};
use tilee_rules::clock::Zone;
use tilee_rules::email::EmailAddress;
use tilee_rules::{Language, own_words, text};
use tilee_storage::NewAddress;
use tilee_storage::joining::NewPerson;

use crate::codes::{Claim, Codes, Holder, Proven, Wants, no_challenge};
use crate::entry::{Entry, FromOutside, SignedIn, WithCookies, language_of};
use crate::identities::{Identities, Waiting};
use crate::joining::{Joining, Problem, Unfit};
use crate::passwords::{Chosen, Passwords};

const BODY: usize = 16 * 1024;
/// Nothing longer is looked at for a handle.
const LONGEST_HANDLE: usize = 200;
const MINUTE: Duration = Duration::from_secs(60);

struct SignUp {
    entry: Arc<Entry>,
    passwords: Arc<Passwords>,
    codes: Arc<Codes>,
    identities: Arc<Identities>,
    joining: Arc<Joining>,
    boards: Boards,
    /// The handles that somebody asks about while they type: with a code, and with a provider alone.
    asked: Rate<Holder>,
    asked_without: Rate<Client>,
}

/// Who somebody says they are.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(rename = "NewAccount", !default)]
struct Asked {
    #[schemars(with = "String")]
    handle: Value,
    #[schemars(with = "String")]
    name: Value,
    /// None is sent by whoever comes from a provider and signs in with that alone.
    #[schemars(default)]
    password: Option<Password>,
    /// An IANA name.
    #[schemars(default, with = "String")]
    timezone: Value,
    #[schemars(default, with = "Language")]
    language: Value,
    /// The hash of the terms of use that they accept, on a server that has some.
    #[schemars(default, with = "String")]
    terms: Value,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "HandleTyped")]
struct Typed {
    #[serde(default)]
    #[schemars(!default)]
    handle: String,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "HandleCheck")]
struct Checked {
    handle: String,
    available: bool,
    /// Why it is not, for the page, which has its own words for some, and for a person.
    problem: Option<Unfit>,
    message: Option<String>,
}

/// What an invitation's page is told of it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "InvitationLink")]
struct Link {
    valid: bool,
    /// The only handle that it is for.
    handle: Option<String>,
    /// Whoever uses it proves an e-mail address with a code first.
    address: bool,
}

/// `/api/signup` for somebody who proved an address, and `/api/invites/{code}` for whoever has an invitation.
pub(crate) fn routes(entry: &Arc<Entry>, passwords: &Arc<Passwords>, codes: &Arc<Codes>, identities: &Arc<Identities>, joining: &Arc<Joining>, boards: &Boards) -> Routes {
    let all = Arc::new(SignUp {
        entry: Arc::clone(entry),
        passwords: Arc::clone(passwords),
        codes: Arc::clone(codes),
        identities: Arc::clone(identities),
        joining: Arc::clone(joining),
        boards: boards.clone(),
        asked: Rate::new(60, MINUTE),
        asked_without: Rate::new(30, MINUTE),
    });
    let state = || Arc::clone(&all);
    Routes::new()
        .at("/api/signup", Who::ANYBODY, post(SignUp::with_code).with_state(state()))
        .at("/api/signup/handle", Who::ANYBODY, get(SignUp::check_handle).with_state(state()))
        .at("/api/invites/{code}", Who::ANYBODY, get(SignUp::show_invite).with_state(state()))
        .at("/api/invites/{code}/accept", Who::ANYBODY, post(SignUp::with_invite).with_state(state()))
}

/// What somebody came with to make an account, which is used up when they have it.
#[derive(Default)]
struct With {
    /// The hash of the invitation's code.
    invite: Option<String>,
    /// The address that they proved with a code.
    proven: Option<Proven>,
    /// Who they are at a provider, which is how they sign in instead of with a password.
    waiting: Option<Waiting>,
    /// An address that the provider proved, and where they are, to be counted among those who came without an invitation.
    /// Whoever proves one with a code was counted when they asked for that.
    counted: Option<(EmailAddress, Client)>,
}

/// An account was made, and its person is signed in to it.
type Joined = (StatusCode, WithCookies<SignedIn>);

impl SignUp {
    async fn with_code(State(this): State<Arc<Self>>, _: FromOutside, from: Client, headers: HeaderMap, sent: Body<Asked>) -> Answer<Joined> {
        let asked = sent.json(BODY).await?;
        let waiting = this.waiting(&headers, &asked)?;
        // With an address that the provider proves, any code is left as it is.
        let by_provider = waiting.as_ref().and_then(Waiting::proven).cloned();
        let proven = by_provider.is_none().then(|| this.proven(&headers)).transpose()?;
        let claim = proven.as_ref().map(|proven| &proven.claim);
        let invite = claim.and_then(Claim::invite).map(|invite| invite.code.clone());
        if waiting.as_ref().is_some_and(|waiting| waiting.invite != invite) {
            return Err(another_invitation());
        }
        let (mut person, password) = this.read(asked, waiting.is_some())?;
        // The one of the page on which they began.
        let language = claim.map_or_else(Language::default, |claim| claim.language);
        person.language.get_or_insert_with(|| language.to_string());
        person.address = by_provider.as_ref().or(claim.map(|claim| &claim.address)).map(NewAddress::from);
        let counted = by_provider.map(|address| (address, from));
        this.join(person, password, With { invite, proven, waiting, counted }).await
    }

    async fn check_handle(State(this): State<Arc<Self>>, _: FromOutside, from: Client, headers: HeaderMap, Query(typed): Query<Typed>) -> Answer<Json<Checked>> {
        let now = this.entry.kit.clock.now();
        let (invite, counted) = match (this.proven(&headers), this.identities.waiting(&headers)) {
            (Ok(proven), _) => (proven.claim.invite().map(|invite| invite.code.clone()), this.asked.take(proven.holder, now)),
            (Err(_), Some(Ok(waiting))) => (waiting.invite, this.asked_without.take(from, now)),
            (Err(refusal), _) => return Err(refusal),
        };
        let too_many = |_| Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_checks", "too many handles were checked in a minute; wait a moment").retry_after(Wait(MINUTE));
        counted.map_err(too_many)?;
        let handle = handle_in(&typed.handle);
        let check = this.entry.kit.look_at_all(move |everyone| {
            let problem = Problem::of(everyone, &handle, invite.as_deref())?;
            let (problem, message) = problem.map(|Problem { what, message }| (what, message)).unzip();
            Ok(Checked { handle, available: problem.is_none(), problem, message })
        });
        check.await.map(Json)
    }

    async fn show_invite(State(this): State<Arc<Self>>, Path(code): Path<String>) -> Answer<Json<Link>> {
        let invitation = this.entry.kit.look_at_all(move |everyone| Ok(everyone.open_invitation(&hash(&code))?)).await?;
        let is_valid = invitation.is_some();
        Ok(Json(Link { valid: is_valid, handle: invitation.and_then(|invitation| invitation.handle), address: this.entry.post.is_set_up() }))
    }

    async fn with_invite(State(this): State<Arc<Self>>, Path(code): Path<String>, headers: HeaderMap, sent: Body<Asked>) -> Answer<Joined> {
        let code = hash(&code);
        let (joining, asked) = (Arc::clone(&this.joining), code.clone());
        this.entry.kit.look_at_all(move |everyone| joining.admits(everyone, Some(&asked))).await?;
        if this.entry.post.is_set_up() {
            let message = "this server registers with an e-mail address and its code: POST /api/codes with purpose \"signup\"";
            return Err(Refusal::conflict("address_required", message));
        }
        // The page of this way has one sentence for a name or a password that cannot be.
        let as_one = |refusal: Refusal| match refusal.code() {
            "invalid_name" | "invalid_password" => Refusal::invalid("invalid_body", refusal.to_string()),
            _ => refusal,
        };
        let asked = sent.json(BODY).await?;
        let waiting = this.waiting(&headers, &asked)?;
        if waiting.as_ref().is_some_and(|waiting| waiting.invite.as_ref() != Some(&code)) {
            return Err(another_invitation());
        }
        let (mut person, password) = this.read(asked, waiting.is_some()).map_err(as_one)?;
        person.timezone = None;
        this.join(person, password, With { invite: Some(code), waiting, ..With::default() }).await
    }

    /// What the browser that asks has proven, to have an account with it.
    fn proven(&self, headers: &HeaderMap) -> Answer<Proven> {
        let proven = self.codes.proven(headers)?;
        if matches!(proven.claim.wants, Wants::Account { .. }) { Ok(proven) } else { Err(no_challenge()) }
    }

    /// Who they are at a provider, if they come from one and chose no password.
    fn waiting(&self, headers: &HeaderMap, asked: &Asked) -> Answer<Option<Waiting>> {
        if asked.password.is_some() { Ok(None) } else { self.identities.waiting(headers).transpose() }
    }

    /// Whoever that is to be, without what they sign in with, if they can be it as far as what they sent tells. The password
    /// is there but for somebody who has another way in.
    fn read(&self, Asked { handle, name, password, timezone, language, terms }: Asked, has_other: bool) -> Answer<(NewPerson, Option<Chosen>)> {
        let handle = handle_in(handle.as_str().unwrap_or_default());
        if let Some(problem) = Problem::in_word(&handle) {
            return Err(problem.into());
        }
        let name = name.as_str().ok_or_else(|| Refusal::invalid("invalid_name", "name is required"))?;
        let name = own_words::account(name).map_err(|unfit| Refusal::invalid("invalid_name", unfit.to_string()))?;
        let password = (!has_other).then(|| Chosen::read(&password.unwrap_or_default())).transpose()?;
        let no_zone = || Refusal::invalid("invalid_timezone", "timezone must be an IANA name such as \"Europe/Berlin\"");
        let timezone = (!timezone.is_null()).then(|| timezone.as_str().and_then(Zone::named).ok_or_else(no_zone)).transpose()?;
        let language = language_of(&language)?;
        let person = NewPerson {
            id: String::new(),
            handle,
            name,
            password: String::new(),
            language: language.map(|language| language.to_string()),
            timezone: timezone.map(|zone| zone.name().to_owned()),
            terms: self.entry.accepts(&terms)?,
            address: None,
            identity: None,
        };
        Ok((person, password))
    }

    /// Makes the account, once, with what they came with, and has their browser forget that.
    async fn join(&self, mut person: NewPerson, password: Option<Chosen>, With { invite, proven, waiting, counted }: With) -> Answer<Joined> {
        let (kit, joining, codes) = (&self.entry.kit, Arc::clone(&self.joining), Arc::clone(&self.codes));
        let forgets = [proven.as_ref().map(|_| self.codes.forget()), waiting.as_ref().map(|_| self.identities.forget())];
        if let Some(password) = password {
            let (handle, invite, joining) = (person.handle.clone(), invite.clone(), Arc::clone(&self.joining));
            kit.look_at_all(move |everyone| joining.may_join(everyone, &handle, invite.as_deref())).await?;
            person.password = self.passwords.hash(password).await?;
        }
        let (identity, provider) = waiting.map(|waiting| (waiting.identity, waiting.provider)).unzip();
        person.identity = identity;
        let join = kit.change_all(move |everyone| {
            let signed_in: SignedIn = joining.join(everyone, person, invite.as_deref(), provider.as_deref())?;
            if let Some((address, from)) = counted {
                joining.count(everyone, &address, from)?;
            }
            // Somebody may have sent it twice.
            if proven.is_some_and(|proven| !codes.use_up(&proven)) { Err(no_challenge()) } else { Ok(signed_in) }
        });
        let signed_in = join.await?;
        // Before anybody looks at it.
        self.boards.begin(&signed_in.person).await;
        Ok((StatusCode::CREATED, (AppendHeaders(forgets.into_iter().flatten().collect()), signed_in)))
    }
}

/// Somebody went to the provider from another page than the one that they are on now.
fn another_invitation() -> Refusal {
    Refusal::conflict("identity_mismatch", "the sign-in through another service was started for another invitation, or without one: start again from this page")
}

/// A handle as somebody typed it.
fn handle_in(typed: &str) -> String {
    let typed: String = typed.chars().take(LONGEST_HANDLE).collect();
    text::trim(&typed).to_lowercase()
}
