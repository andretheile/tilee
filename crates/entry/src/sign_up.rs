//! Making an account in the browser. With mail, somebody proves an address first ([`crate::codes`]) and then chooses who
//! they are here. On a server without mail, an invitation alone does.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{AppendHeaders, IntoResponse, Json};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_boards::Boards;
use tilee_kit::limits::{Rate, Wait};
use tilee_kit::secrets::hash;
use tilee_kit::{Answer, Password, Refusal, Routes, Sent, Who};
use tilee_rules::clock::Zone;
use tilee_rules::{own_words, text};
use tilee_storage::NewAddress;
use tilee_storage::joining::NewPerson;

use crate::codes::{Claim, Codes, Holder, Proven, Wants, no_challenge};
use crate::entry::{Entry, FromOutside, SignedIn, language_of};
use crate::joining::{Joining, Problem};
use crate::passwords::{Chosen, Passwords};

const BODY: usize = 16 * 1024;
/// Nothing longer is looked at for a handle.
const LONGEST_HANDLE: usize = 200;

struct SignUp {
    entry: Arc<Entry>,
    passwords: Arc<Passwords>,
    codes: Arc<Codes>,
    joining: Arc<Joining>,
    boards: Boards,
    /// The handles that somebody asks about while they type.
    asked: Rate<Holder>,
}

/// Who somebody says they are.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Asked {
    handle: Value,
    name: Value,
    password: Password,
    timezone: Value,
    language: Value,
    terms: Value,
}

#[derive(Deserialize)]
struct Typed {
    #[serde(default)]
    handle: String,
}

#[derive(Serialize)]
struct Checked {
    handle: String,
    available: bool,
    /// Why it is not, for the page, which has its own words for some, and for a person.
    problem: Option<&'static str>,
    message: Option<String>,
}

/// `/api/signup` for somebody who proved an address, and `/api/invites/{code}` for whoever has an invitation.
pub(crate) fn routes(entry: &Arc<Entry>, passwords: &Arc<Passwords>, codes: &Arc<Codes>, joining: &Arc<Joining>, boards: &Boards) -> Routes {
    let asked = Rate::new(60, Duration::from_secs(60));
    let all =
        Arc::new(SignUp { entry: Arc::clone(entry), passwords: Arc::clone(passwords), codes: Arc::clone(codes), joining: Arc::clone(joining), boards: boards.clone(), asked });
    let state = || Arc::clone(&all);
    Routes::new()
        .at("/api/signup", Who::ANYBODY, post(SignUp::with_code).with_state(state()))
        .at("/api/signup/handle", Who::ANYBODY, get(SignUp::check_handle).with_state(state()))
        .at("/api/invites/{code}", Who::ANYBODY, get(SignUp::show_invite).with_state(state()))
        .at("/api/invites/{code}/accept", Who::ANYBODY, post(SignUp::with_invite).with_state(state()))
}

impl SignUp {
    async fn with_code(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap, sent: Sent) -> Answer<impl IntoResponse> {
        let proven = this.proven(&headers)?;
        let (mut person, password) = this.read(sent.json(BODY).await?)?;
        let Claim { address, language, .. } = &proven.claim;
        person.address = Some(NewAddress::from(address));
        // The one of the page on which they began.
        person.language.get_or_insert_with(|| language.to_string());
        let code = proven.claim.invite().map(|invite| invite.code.clone());
        let signed_in = this.join(person, password, code, Some(proven)).await?;
        Ok((AppendHeaders([this.codes.forget()]), signed_in))
    }

    async fn check_handle(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap, Query(typed): Query<Typed>) -> Answer<Json<Checked>> {
        let proven = this.proven(&headers)?;
        if this.asked.take(proven.holder.clone(), this.entry.kit.clock.now()).is_err() {
            let refusal = Refusal::new(StatusCode::TOO_MANY_REQUESTS, "too_many_checks", "too many handles were checked in a minute; wait a moment");
            return Err(refusal.retry_after(Wait(Duration::from_secs(60))));
        }
        let handle = handle_in(&typed.handle);
        let check = this.entry.kit.look_at_all(move |everyone| {
            let problem = Problem::of(everyone, &handle, proven.claim.invite().map(|invite| &*invite.code))?;
            let (problem, message) = problem.map(|Problem { what, message }| (what, message)).unzip();
            Ok(Checked { handle, available: problem.is_none(), problem, message })
        });
        check.await.map(Json)
    }

    async fn show_invite(State(this): State<Arc<Self>>, Path(code): Path<String>) -> Answer<Json<Value>> {
        let invitation = this.entry.kit.look_at_all(move |everyone| Ok(everyone.open_invitation(&hash(&code))?)).await?;
        let is_valid = invitation.is_some();
        Ok(Json(json!({ "valid": is_valid, "handle": invitation.and_then(|invitation| invitation.handle), "address": this.entry.post.is_set_up() })))
    }

    async fn with_invite(State(this): State<Arc<Self>>, Path(code): Path<String>, sent: Sent) -> Answer<impl IntoResponse> {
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
        let (mut person, password) = this.read(sent.json(BODY).await?).map_err(as_one)?;
        person.timezone = None;
        this.join(person, password, Some(code), None).await
    }

    /// What the browser that asks has proven, to have an account with it.
    fn proven(&self, headers: &HeaderMap) -> Answer<Proven> {
        let proven = self.codes.proven(headers)?;
        if matches!(proven.claim.wants, Wants::Account { .. }) { Ok(proven) } else { Err(no_challenge()) }
    }

    /// Whoever that is to be, without what they sign in with, if they can be it as far as what they sent tells.
    fn read(&self, Asked { handle, name, password, timezone, language, terms }: Asked) -> Answer<(NewPerson, Chosen)> {
        let handle = handle_in(handle.as_str().unwrap_or_default());
        if let Some(problem) = Problem::in_word(&handle) {
            return Err(problem.into());
        }
        let name = name.as_str().ok_or_else(|| Refusal::invalid("invalid_name", "name is required"))?;
        let name = own_words::account(name).map_err(|unfit| Refusal::invalid("invalid_name", unfit.to_string()))?;
        let password = Chosen::read(&password)?;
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

    /// Makes the account, once, for what was proven, if anything had to be.
    async fn join(&self, mut person: NewPerson, password: Chosen, code: Option<String>, proven: Option<Proven>) -> Answer<impl IntoResponse + use<>> {
        let (kit, joining, codes) = (&self.entry.kit, Arc::clone(&self.joining), Arc::clone(&self.codes));
        let (handle, asked, may_join) = (person.handle.clone(), code.clone(), Arc::clone(&self.joining));
        kit.look_at_all(move |everyone| may_join.may_join(everyone, &handle, asked.as_deref())).await?;
        person.password = self.passwords.hash(password).await?;
        let join = kit.change_all(move |everyone| {
            let signed_in: SignedIn = joining.join(everyone, person, code.as_deref())?;
            // Somebody may have sent it twice.
            if proven.is_some_and(|proven| !codes.use_up(&proven)) { Err(no_challenge()) } else { Ok(signed_in) }
        });
        let signed_in = join.await?;
        // Before anybody looks at it.
        self.boards.begin(&signed_in.person).await;
        Ok((StatusCode::CREATED, signed_in))
    }
}

/// A handle as somebody typed it.
fn handle_in(typed: &str) -> String {
    let typed: String = typed.chars().take(LONGEST_HANDLE).collect();
    text::trim(&typed).to_lowercase()
}
