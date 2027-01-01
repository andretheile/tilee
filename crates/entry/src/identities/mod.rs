//! Signing in through an identity provider, such as the one of a company or a school, with OpenID Connect.
//!
//! Somebody goes to the provider's page and comes back from it ([`Identities::come_back`]). Who they are there is an
//! identity: the provider's issuer and a subject. It signs in the account that has it, if there is one. An account never
//! gets one because of an e-mail address: the person adds it when they are signed in, or makes the account with it. Until
//! then it waits in their browser ([`Identities::waiting`]). Whoever has no password also shows with it that they are
//! still themselves ([`Confirmations`]).
//!
//! Whoever comes back is always sent on, to one of the page's own addresses, and never to one that somebody sent along.

mod flows;
mod provider;
mod settings;
mod token;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::header::{CACHE_CONTROL, LOCATION, REFERRER_POLICY, SET_COOKIE};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Json};
use axum::routing::{self, any};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::clients::Client;
use tilee_kit::limits::Rate;
use tilee_kit::secrets::{hash, is_same, random};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::typed::{Body, Done, Written, delete, get, post};
use tilee_kit::{Answer, Asks, Confirmed, Everyone, Place, Refusal, Routes, Who, WithPassword};
use tilee_net::Net;
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::Mail;
use tilee_storage::{State as Standing, Time};
use tokio::sync::Semaphore;

use crate::confirmations::Confirmations;
use crate::entry::{Entry, FromOutside, Person, Way, WithCookies, too_many};
use crate::joining::Joining;
use crate::once::Once;
use crate::store::joining::NewIdentity;
use crate::store::ways_in::Identity;
use crate::store::{Refusal as Refused, ways_in};
use flows::{FLOW_LIFE, Flow, Found, Newcomer, Purpose, Sealed};
use provider::{Provider, Somebody};
use token::LEEWAY;

const BODY: usize = 16 * 1024;
/// How long the code is that a provider gives. No longer one is asked about.
const LONGEST_CODE: usize = 2048;
const WINDOW: Duration = Duration::from_secs(15 * 60);
/// How often somebody at one address goes to a provider within the window, and how often they come back.
const TRIES: usize = 30;
/// For how many a provider is asked at once. A slow one is not to hold up more, and this costs the server little.
const AT_ONCE: usize = 8;

pub(crate) struct Identities {
    entry: Arc<Entry>,
    joining: Arc<Joining>,
    confirmations: Arc<Confirmations>,
    /// In the order in which the page offers them.
    providers: Vec<Arc<Provider>>,
    flows: Sealed<Flow>,
    /// The flows that somebody came back from.
    used: Once,
    newcomers: Sealed<Newcomer>,
    starts: Rate<Client>,
    returns: Rate<Client>,
    asking: Semaphore,
}

/// Somebody whom a provider knows, and who has no account here yet.
pub(crate) struct Waiting {
    pub identity: NewIdentity,
    /// What people know the provider as.
    pub provider: String,
    /// Their e-mail address, where the provider proves it.
    pub address: Option<EmailAddress>,
    /// The hash of the code of the invitation that they came with.
    pub invite: Option<String>,
}

/// A provider that the page has a button for.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "IdentityProvider")]
pub(crate) struct Offered {
    id: String,
    name: String,
}

/// One of a person's, as the page gets it.
#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "IdentityInfo")]
struct Info<'a> {
    id: &'a str,
    /// The provider's id.
    provider: &'a str,
    /// What people know it as.
    name: &'a str,
    created_at: &'a str,
    last_used_at: Option<&'a str>,
    /// Whether it signs in now. The server may not offer its provider any more.
    available: bool,
}

#[derive(Serialize, JsonSchema)]
#[schemars(rename = "Identities")]
struct Own<'a> {
    identities: Vec<Info<'a>>,
}

/// Somebody who comes from a provider and has no account yet.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "IdentityWaiting")]
struct Known {
    provider: Offered,
    /// Only one that the provider proves.
    address: Option<String>,
    /// They prove an e-mail address with a code first.
    code: bool,
}

/// Where the page goes, for the person to sign in there.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ProviderPage")]
struct There {
    url: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ProviderSignIn")]
struct SignIn {
    #[serde(rename = "purpose")]
    _purpose: OnlySignIn,
    /// The code of the invitation whose page they are on.
    invite: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(inline)]
enum OnlySignIn {
    #[serde(rename = "signin")]
    SignIn,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ConfirmReturn")]
struct Return {
    /// Where the page asked for it.
    #[serde(rename = "return")]
    to: Place,
}

/// Where somebody who came back goes, and what their browser keeps from now on.
struct Onward {
    to: String,
    keeps: Option<HeaderValue>,
}

impl Offered {
    fn of(provider: &Provider) -> Self {
        Self { id: provider.id().to_owned(), name: provider.name().to_owned() }
    }
}

impl Waiting {
    /// The address that an account gets on the provider's word alone. An invitation is for whoever proves an address with a
    /// code, as every other one is.
    pub fn proven(&self) -> Option<&EmailAddress> {
        self.address.as_ref().filter(|_| self.invite.is_none())
    }
}

/// Every identity provider that the server offers. On a server without any, all of its routes say so.
pub(crate) fn routes(entry: &Arc<Entry>, joining: &Arc<Joining>, confirmations: &Arc<Confirmations>, env: &Env, net: &Net) -> Result<(Arc<Identities>, Routes), Wrong> {
    const START: &str = "/api/signin/oidc/{provider}";
    const COME_BACK: &str = "/api/signin/oidc/{provider}/callback";
    const NEWCOMER: &str = "/api/signup/identity";
    const OWN: &str = "/api/me/identities";
    // A provider to add one of, or one to remove.
    const ONE: &str = "/api/me/identities/{id}";
    const CONFIRM: &str = "/api/me/confirm/{provider}";
    let kit = &entry.kit;
    let providers = settings::read(env, &kit.settings.origin)?;
    let is_off = providers.is_empty();
    let identities = Arc::new(Identities {
        entry: Arc::clone(entry),
        joining: Arc::clone(joining),
        confirmations: Arc::clone(confirmations),
        providers: providers.into_iter().map(|configured| Arc::new(Provider::new(configured, kit, net))).collect(),
        flows: Sealed::flows(&kit.settings, &kit.secret),
        used: Once::new(10_000),
        newcomers: Sealed::newcomers(&kit.settings, &kit.secret),
        starts: Rate::new(TRIES, WINDOW),
        returns: Rate::new(TRIES, WINDOW),
        asking: Semaphore::new(AT_ONCE),
    });
    let starts = Arc::clone(&identities);
    kit.work.begin(async move { starts.note_stranded().await });
    let state = || Arc::clone(&identities);
    let routes = if is_off {
        let off = async || Refusal::missing("oidc_off", "this server offers no sign-in through another service (OIDC_FILE is not set)");
        let paths = [(START, Who::ANYBODY), (COME_BACK, Who::ANYBODY), (NEWCOMER, Who::ANYBODY), (OWN, Who::PERSON), (ONE, Who::PERSON), (CONFIRM, Who::PERSON)];
        paths.into_iter().fold(Routes::new(), |routes, (path, who)| routes.at(path, who, any(off)))
    } else {
        Routes::new()
            .at(START, Who::ANYBODY, post(Identities::sign_in).with_state(state()))
            .at(COME_BACK, Who::ANYBODY, routing::get(Identities::come_back).with_state(state()))
            .at(NEWCOMER, Who::ANYBODY, get(Identities::show_newcomer).with_state(state()))
            .at(OWN, Who::PERSON, get(Identities::own).with_state(state()))
            .at(ONE, Who::PERSON, delete(Identities::remove).post(Identities::add).with_state(state()))
            .at(CONFIRM, Who::PERSON, post(Identities::confirm).with_state(state()))
    };
    Ok((identities, routes))
}

impl Identities {
    /// The providers that one can sign in with, in the order in which the page shows them.
    pub fn offered(&self) -> Vec<Offered> {
        self.providers.iter().map(|provider| Offered::of(provider)).collect()
    }

    /// Whoever waits in this browser for an account; 410 `identity_expired` if they waited too long, or the server does not
    /// offer their provider any more.
    pub fn waiting(&self, headers: &HeaderMap) -> Option<Answer<Waiting>> {
        let newcomer = match self.newcomers.of(headers, self.entry.kit.clock.now()) {
            Found::It(newcomer, _) => Some(newcomer),
            Found::Ended => None,
            Found::Foreign | Found::Nothing => return None,
        };
        let waiting = newcomer.and_then(|Newcomer { provider, issuer, subject, address, invite }| {
            let known = self.providers.iter().find(|one| one.knows(&provider, &issuer))?;
            let identity = NewIdentity { id: format!("oi_{}", random::<12>()), provider, issuer, subject };
            let (address, invite) = (address.as_deref().and_then(EmailAddress::read), invite.as_deref().map(hash));
            Some(Waiting { identity, provider: known.name().to_owned(), address, invite })
        });
        let ended = || Refusal::new(StatusCode::GONE, "identity_expired", "the sign-in through another service waited more than 15 minutes for its account: start again");
        Some(waiting.ok_or_else(ended))
    }

    /// Has the browser forget who waited there, with the answer to the account that they made.
    pub fn forget(&self) -> (HeaderName, HeaderValue) {
        (SET_COOKIE, self.newcomers.forget())
    }

    async fn show_newcomer(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap) -> Answer<Json<Known>> {
        let none = || Refusal::missing("no_identity", "no sign-in through another service waits here: it ended after 15 minutes, or none was started");
        let waiting = this.waiting(&headers).and_then(Result::ok).ok_or_else(none)?;
        let provider = this.provider(&waiting.identity.provider)?;
        let needs_code = this.entry.post.is_set_up() && waiting.proven().is_none();
        let address = waiting.address.as_ref().map(ToString::to_string);
        Ok(Json(Known { provider: Offered::of(provider), address, code: needs_code }))
    }

    /// Sends somebody to a provider to sign in, or, from the page of an invitation, to make an account.
    async fn sign_in(State(this): State<Arc<Self>>, _: FromOutside, from: Client, Path(provider): Path<String>, sent: Body<SignIn>) -> Answer<WithCookies<Json<There>>> {
        let provider = this.provider(&provider)?;
        this.may_start(from)?;
        let SignIn { invite, .. } = sent.json(BODY).await?;
        let is_code = |code: &String| code.len() == 43 && code.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
        if !invite.as_ref().is_none_or(is_code) {
            return Err(Refusal::invalid("invalid_body", "\"invite\" is the code of an invitation's page"));
        }
        this.start(provider, Purpose::SignIn { invite }).await
    }

    async fn own(State(this): State<Arc<Self>>, _: FromOutside, person: Person) -> Answer<Written<Own<'static>>> {
        let own = this.entry.kit.look_at_all(move |everyone| Ok(ways_in::identities(everyone, &person.id)?)).await?;
        Ok(Written::json(Own { identities: own.iter().map(|identity| this.info(identity)).collect() }))
    }

    /// Sends a person to a provider so that they can sign in with it from now on, once they have confirmed that it is them.
    async fn add(
        State(this): State<Arc<Self>>,
        _: FromOutside,
        person: Person,
        Path(provider): Path<String>,
        asks: Asks,
        sent: Body<WithPassword>,
    ) -> Answer<(Confirmed, WithCookies<Json<There>>)> {
        let provider = this.provider(&provider)?;
        let WithPassword { password } = sent.json(BODY).await?;
        let (kit, id, wanted) = (&this.entry.kit, Arc::clone(&person.id), Arc::clone(provider));
        let look = kit.look_at_all(move |everyone| {
            let has_one = ways_in::identities(everyone, &id)?.iter().any(|identity| identity.provider == wanted.id());
            let message = || format!("this account has a sign-in with {} already; remove it first to add another", wanted.name());
            if has_one { Err(Refusal::conflict("identity_exists", message())) } else { Ok(()) }
        });
        look.await?;
        let confirmed = kit.confirm(asks, password, Place::SignIns).await?;
        let purpose = Purpose::Link { session: person.session.to_string(), person: person.id.to_string() };
        // It may have ended while the password was checked.
        kit.look_at_all(move |everyone| person.still(everyone)).await?;
        Ok((confirmed, this.start(provider, purpose).await?))
    }

    /// Sends a person who has no password to a provider, to show there that it is them.
    async fn confirm(
        State(this): State<Arc<Self>>,
        _: FromOutside,
        from: Client,
        person: Person,
        Path(provider): Path<String>,
        sent: Body<Return>,
    ) -> Answer<WithCookies<Json<There>>> {
        let provider = this.provider(&provider)?;
        let Return { to: back } = sent.json(BODY).await?;
        let (id, wanted) = (Arc::clone(&person.id), Arc::clone(provider));
        let look = this.entry.kit.look_at_all(move |everyone| {
            if ways_in::password(everyone, &id)?.is_none_or(|password| !password.is_empty()) {
                return Err(Refusal::conflict("has_password", "this account confirms with its password"));
            }
            let has_one = ways_in::identities(everyone, &id)?.iter().any(|identity| wanted.knows(&identity.provider, &identity.issuer));
            has_one.then_some(()).ok_or_else(|| Refusal::conflict("no_sign_in", format!("this account has no sign-in with {}", wanted.name())))
        });
        look.await?;
        this.may_start(from)?;
        this.start(provider, Purpose::Confirm { session: person.session.to_string(), person: person.id.to_string(), back }).await
    }

    async fn remove(State(this): State<Arc<Self>>, _: FromOutside, person: Person, Path(id): Path<String>) -> Answer<Json<Done>> {
        let that = Arc::clone(&this);
        let remove = this.entry.kit.change_all(move |everyone| {
            person.still(everyone)?;
            let own = ways_in::identities(everyone, &person.id)?;
            let one = own.iter().find(|one| one.id == id).ok_or_else(|| Refusal::missing("not_found", "there is no such sign-in"))?;
            let signs_in = |one: &Identity| that.of(one).is_some();
            let has_other = ways_in::password(everyone, &person.id)?.is_some_and(|password| !password.is_empty()) || own.iter().any(|other| other.id != one.id && signs_in(other));
            if signs_in(one) && !has_other {
                return Err(Refusal::conflict("last_sign_in", "this is the last way into this account; add another first"));
            }
            ways_in::remove_identity(everyone, &person.id, &one.id)?;
            that.tell(everyone, &person.id, that.name_of(one), |handle, provider| Mail::SignInRemoved { handle, provider })
        });
        remove.await.map(|()| Json(Done::IT_IS))
    }

    /// Somebody comes back from a provider.
    async fn come_back(
        State(this): State<Arc<Self>>,
        _: FromOutside,
        from: Client,
        Path(provider): Path<String>,
        Query(brought): Query<HashMap<String, String>>,
        headers: HeaderMap,
    ) -> Answer<impl IntoResponse> {
        let (to, keeps) = match this.arrive(&provider, &brought, &headers, from).await {
            Ok(Onward { to, keeps }) => (to, keeps),
            // The first page has a sentence for each.
            Err(stopped) if stopped.code().starts_with("oidc_") => (format!("/?signin={}", stopped.code()), None),
            Err(broken) => return Err(broken),
        };
        // Whatever came of it, the flow ends here, and the address of the next page has nothing of this one.
        let cookies = [Some(this.flows.forget()), keeps].into_iter().flatten().map(|cookie| (SET_COOKIE, cookie));
        let headers = [(LOCATION, to), (CACHE_CONTROL, "no-store".to_owned()), (REFERRER_POLICY, "no-referrer".to_owned())];
        Ok((StatusCode::FOUND, headers, AppendHeaders(cookies.collect::<Vec<_>>())))
    }

    async fn arrive(self: &Arc<Self>, provider: &str, brought: &HashMap<String, String>, headers: &HeaderMap, from: Client) -> Answer<Onward> {
        let (kit, failed) = (&self.entry.kit, || stopped("failed"));
        let now = kit.clock.now();
        let provider = self.provider(provider).map_err(|_| failed())?;
        let (flow, ends) = match self.flows.of(headers, now) {
            Found::It(flow, ends) => (flow, ends),
            Found::Foreign => return Err(failed()),
            Found::Ended | Found::Nothing => return Err(stopped("expired")),
        };
        if flow.provider != provider.id() || !brought.get("state").is_some_and(|state| is_same(state, &flow.state)) {
            return Err(failed());
        }
        // Counted only for somebody whom this server sent there. Otherwise anybody could use up what many people share who
        // are at one address.
        self.returns.take(from, now).map_err(|_| stopped("busy"))?;
        if let Some(why) = brought.get("error") {
            return Err(stopped(if why == "access_denied" { "cancelled" } else { "failed" }));
        }
        let code = brought.get("code").filter(|code| (1..=LONGEST_CODE).contains(&code.len())).ok_or_else(failed)?;
        // A copy of what this browser has and brought is of no use to anybody after this.
        if !self.used.use_up(&hash(&flow.state), ends, now) {
            return Err(failed());
        }
        let somebody = {
            let _asking = self.asking.try_acquire().map_err(|_| {
                self.returns.give_back(&from);
                stopped("busy")
            })?;
            provider.who(&flow, code).await.map_err(|refused| if refused == provider::Refused::Unreachable { stopped("unreachable") } else { failed() })?
        };
        let (this, provider, session) = (Arc::clone(self), Arc::clone(provider), kit.session.of(headers).map(hash));
        let settle = kit.change_all(move |everyone| match flow.purpose {
            Purpose::SignIn { invite } => this.signs_in(everyone, &provider, somebody, invite),
            Purpose::Link { session: began, person } => {
                is_still(everyone, session.as_deref(), &began, &person)?;
                this.links(everyone, &provider, &somebody.identity, &person)
            }
            Purpose::Confirm { session: began, person, back } => {
                is_still(everyone, session.as_deref(), &began, &person)?;
                this.confirms(everyone, &provider, &somebody, (&began, &person), back, ends - FLOW_LIFE)
            }
        });
        settle.await
    }

    /// Signs in whoever has the identity. Whoever has no account goes to where they can make one, if they can.
    fn signs_in(&self, everyone: &Everyone<'_>, provider: &Provider, Somebody { identity, address, .. }: Somebody, invite: Option<String>) -> Answer<Onward> {
        if let Some(known) = ways_in::find_identity(everyone, &identity.issuer, &identity.subject)? {
            // An account that is being deleted is as one that is not there.
            if !provider.knows(&known.provider, &known.issuer) || matches!(everyone.state(&known.user_id)?, Standing::Deleting | Standing::Deleted) {
                return Err(stopped("unknown"));
            }
            ways_in::used_identity(everyone, &known.id)?;
            let signed_in = self.entry.begin_session(everyone, &known.user_id, Way::Provider)?.ok_or_else(|| stopped("suspended"))?;
            return Ok(Onward { to: "/".to_owned(), keeps: Some(signed_in.cookie) });
        }
        let (with_invite, id) = (invite.filter(|code| self.joining.admits(everyone, Some(&hash(code))).is_ok()), provider.id());
        let to = if let Some(code) = &with_invite {
            format!("/invite/{code}?with={id}")
        } else {
            self.joining.admits(everyone, None).map_err(|refusal| match refusal.code() {
                "invalid_invite" => stopped("unknown"),
                "registration_closed" => stopped("closed"),
                "accounts_full" => stopped("full"),
                _ => refusal,
            })?;
            format!("/signup?with={id}")
        };
        let NewIdentity { provider, issuer, subject, .. } = identity;
        let newcomer = Newcomer { provider, issuer, subject, address: address.map(|address| address.to_string()), invite: with_invite };
        Ok(Onward { to, keeps: Some(self.newcomers.keep(newcomer, everyone.now())) })
    }

    fn links(&self, everyone: &Everyone<'_>, provider: &Provider, identity: &NewIdentity, person: &str) -> Answer<Onward> {
        match ways_in::add_identity(everyone, person, identity)? {
            Ok(true) => self.tell(everyone, person, provider.name(), |handle, provider| Mail::SignInAdded { handle, provider })?,
            // They have this very one already.
            Ok(false) => {}
            Err(Refused::IdentityTaken) => return Err(stopped("taken")),
            Err(_) => return Err(stopped("exists")),
        }
        Ok(Onward { to: page_of(Place::SignIns).to_owned(), keeps: None })
    }

    /// Lets a person who has just shown the provider again that it is them do one thing at the place that asked for it. The
    /// flow began then.
    fn confirms(&self, everyone: &Everyone<'_>, provider: &Provider, somebody: &Somebody, (session, person): (&str, &str), back: Place, began: Time) -> Answer<Onward> {
        let known = ways_in::find_identity(everyone, &somebody.identity.issuer, &somebody.identity.subject)?;
        let own = known.filter(|known| known.user_id == person && provider.knows(&known.provider, &known.issuer)).ok_or_else(|| stopped("failed"))?;
        // It was asked to have them sign in anew. Some providers do not say when somebody did.
        if somebody.proved.is_some_and(|proved| proved < began - LEEWAY) {
            return Err(stopped("stale"));
        }
        ways_in::used_identity(everyone, &own.id)?;
        Ok(Onward { to: page_of(back).to_owned(), keeps: Some(self.confirmations.add(session, back, everyone.now())) })
    }

    fn provider(&self, id: &str) -> Answer<&Arc<Provider>> {
        self.providers.iter().find(|provider| provider.id() == id).ok_or_else(|| Refusal::missing("unknown_provider", "this server offers no sign-in through this service"))
    }

    fn may_start(&self, from: Client) -> Answer<()> {
        let refused = |wait| too_many(wait, "too many sign-in attempts from your address; try again in 15 minutes");
        self.starts.take(from, self.entry.kit.clock.now()).map_err(refused)
    }

    /// The address at the provider that the page goes to, and the cookie with which the browser comes back.
    async fn start(&self, provider: &Provider, purpose: Purpose) -> Answer<WithCookies<Json<There>>> {
        let is_anew = matches!(purpose, Purpose::Confirm { .. });
        let flow = Flow::new(provider.id(), purpose);
        let silent = "the sign-in service does not answer right now; try again later, or sign in with your password";
        let page = provider.page(&flow, is_anew).await.map_err(|_| Refusal::new(StatusCode::BAD_GATEWAY, "oidc_unreachable", silent))?;
        let cookie = self.flows.keep(flow, self.entry.kit.clock.now());
        Ok((AppendHeaders(vec![(SET_COOKIE, cookie)]), Json(There { url: page.to_string() })))
    }

    /// Tells a person by mail that one was added or removed.
    fn tell(&self, everyone: &Everyone<'_>, person: &str, provider: &str, mail: for<'a> fn(&'a str, &'a str) -> Mail<'a>) -> Answer<()> {
        if let Some(account) = everyone.account(person)? {
            self.entry.post.tell(everyone, person, &mail(&account.handle, provider))?;
        }
        Ok(())
    }

    /// The provider that signs somebody in with this identity now, if any does.
    fn of(&self, identity: &Identity) -> Option<&Arc<Provider>> {
        self.providers.iter().find(|provider| provider.knows(&identity.provider, &identity.issuer))
    }

    fn info<'a>(&'a self, identity: &'a Identity) -> Info<'a> {
        Info {
            id: &identity.id,
            provider: &identity.provider,
            name: self.name_of(identity),
            created_at: &identity.created_at,
            last_used_at: identity.last_used_at.as_deref(),
            available: self.of(identity).is_some(),
        }
    }

    /// One that is not offered any more is called by its id.
    fn name_of<'a>(&'a self, identity: &'a Identity) -> &'a str {
        self.provider(&identity.provider).map_or(&identity.provider, |provider| provider.name())
    }

    /// Says at the start how many people cannot get in, as they have no password and nothing else that signs them in now.
    async fn note_stranded(self: Arc<Self>) {
        let (this, kit) = (Arc::clone(&self), &self.entry.kit);
        let count = kit.look_at_all(move |everyone| {
            let people = ways_in::without_password(everyone)?;
            let signs_in = |(provider, issuer): &(String, String)| this.providers.iter().any(|one| one.knows(provider, issuer));
            Ok(people.iter().filter(|person| !person.identities.iter().any(signs_in)).count())
        });
        match count.await {
            Ok(0) => {}
            Ok(accounts) => kit.log.warn("oidc.stranded", &[("accounts", &accounts)]),
            Err(error) => kit.log.warn("oidc.stranded-not-counted", &[("error", &error)]),
        }
    }
}

/// Refuses what was begun in another session than the one that the browser has now, or in one that has ended since.
fn is_still(everyone: &Everyone<'_>, session: Option<&str>, began: &str, person: &str) -> Answer<()> {
    let is_same = session == Some(began) && everyone.acts(began)?.is_some_and(|acts| acts.person == person);
    is_same.then_some(()).ok_or_else(|| stopped("failed"))
}

/// Why somebody who comes back is sent to the first page with nothing done, which has a sentence for it.
fn stopped(why: &str) -> Refusal {
    Refusal::invalid(&format!("oidc_{why}"), "the sign-in through another service came to nothing")
}

/// Where the page asks for something that a person has to confirm.
const fn page_of(place: Place) -> &'static str {
    match place {
        Place::Workspace => "/settings/workspace",
        Place::Connectors => "/settings/connectors",
        Place::Address => "/settings/e-mail-address",
        Place::Password => "/settings/password",
        Place::Passkeys => "/settings/passkeys",
        Place::SignIns => "/settings/sign-ins",
        Place::PageAccounts => "/settings/page-accounts",
        Place::Accounts => "/settings/accounts",
        Place::Account => "/settings/account",
        Place::Apps => "/oauth/authorize",
    }
}
