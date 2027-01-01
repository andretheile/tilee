//! Who is signed in, as the page gets to know it, and what they choose for themselves.

use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::http::header::SET_COOKIE;
use axum::response::{AppendHeaders, Json};
use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tilee_day::Day;
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{Body, delete, get, post, put};
use tilee_kit::{Answer, Asks, By, Caller, Confirmed, Everyone, Place, Refusal, Routes, Who};
use tilee_model::OfferChanged;
use tilee_rules::Language;
use tilee_rules::clock::Zone;
use tilee_rules::text::first_units;
use tilee_storage::{Kind, LOCAL, Named, WorkspaceMode};

use crate::deletion::{self, Asker, IsDeleted, Sure};
use crate::entry::{Entry, Person, WithCookies, language_of, name_in, no_language, not_signed_in};
use crate::first_visit::{self, Stage};
use crate::store::Refusal as Refused;
use crate::store::deleting::With;
use crate::texts::{NO_TERMS, ToAccept};

const BODY: usize = 1024;
/// With the names of the page accounts that go too.
const LEAVING: usize = 16 * 1024;

/// The account that a session acts for, and what the page needs to know of it and of its person.
#[derive(Debug, Serialize, JsonSchema)]
pub(crate) struct Me {
    /// The page account, while the session acts for one.
    user: Named,
    /// An IANA name; null until it is set.
    timezone: Option<String>,
    /// Null until its person chose one.
    #[schemars(with = "Option<Language>")]
    language: Option<String>,
    #[serde(flatten)]
    acting: Option<Acting>,
    #[serde(flatten)]
    on_server: Option<OnServer>,
}

impl Me {
    /// Whom the session acts for, and no more.
    pub(crate) fn who_alone(self) -> Self {
        Self { on_server: None, ..self }
    }
}

/// What there is on a server only. All of it but the first visit and the workspace is the person's who signed in, also
/// while they act for a page account.
#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct OnServer {
    /// They run this server.
    admin: bool,
    onboarding: Stage,
    /// Their e-mail address, once they have shown that it is theirs.
    #[schemars(extend("null" = true))]
    address: Option<String>,
    /// This server's name, as it is in addresses.
    server: String,
    /// Tiles can be shared with people on other servers.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    other_servers: bool,
    /// They came through an identity provider, and confirm with it where others give their password again.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    no_password: bool,
    /// An administrator lets no agent build for them.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    no_builder: bool,
    /// They may use a model of the server's own, and so have the plain chat with it at `/chat`.
    #[serde(skip_serializing_if = "is_not")]
    #[schemars(extend("const" = true))]
    plain_chat: bool,
    workspace_mode: WorkspaceMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    terms: Option<ToAccept>,
}

/// While the session acts for a page account.
#[derive(Debug, Serialize, JsonSchema)]
struct Acting {
    kind: Kind,
    actor: Named,
}

/// What somebody chooses: what they are called, their time zone and their language, or one of them.
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(rename = "MyChoice")]
struct Choice {
    name: Option<String>,
    timezone: Option<String>,
    #[serde(default, deserialize_with = "given")]
    #[schemars(with = "Option<Language>")]
    language: Option<Value>,
    /// The language is a page's guess from the browser, which never takes the place of what somebody chose.
    if_none: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "TermsAccepted")]
struct Accepted {
    /// The hash of the text that they saw.
    #[serde(default)]
    #[schemars(!default, with = "String")]
    terms: Value,
}

/// Null is something that was given.
fn given<'de, D: Deserializer<'de>>(json: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(json).map(Some)
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks so")]
fn is_not(it: &bool) -> bool {
    !it
}

/// `/api/me`, of which a hub without accounts has only who is signed in.
pub(crate) fn routes(entry: &Arc<Entry>, day: &Day) -> Routes {
    let state = || Arc::clone(entry);
    let routes = Routes::new().at("/api/me", Who::PERSON, get(Entry::show_me).with_state(state()));
    if entry.kit.settings.is_local() {
        return routes;
    }
    let live = entry.kit.live.clone();
    // Whether they have the plain chat.
    entry.kit.on(move |OfferChanged { accounts }: &OfferChanged| {
        for account in accounts {
            live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("server-ai"));
        }
    });
    routes.at("/api/me", Who::PERSON, put(Entry::choose).with_state((state(), day.clone()))).at("/api/me", Who::PERSON, delete(Entry::delete_me).with_state(state())).at(
        "/api/me/terms",
        Who::PERSON,
        post(Entry::accept_terms).with_state(state()),
    )
}

impl Entry {
    async fn show_me(State(this): State<Arc<Self>>, caller: Caller) -> Answer<Json<Me>> {
        if caller.by == By::Local {
            let user = Named { handle: LOCAL.to_owned(), name: LOCAL.to_owned() };
            return Ok(Json(Me { user, timezone: None, language: None, acting: None, on_server: None }));
        }
        let kit = Arc::clone(&this.kit);
        let me = kit.look_at_all(move |everyone| {
            let account = &caller.account;
            this.me(everyone, account, caller.person().unwrap_or(account))
        });
        me.await.map(Json)
    }

    /// The time zone is the account's, and the name and the language the person's, also while they act for a page account.
    async fn choose(State((this, day)): State<(Arc<Self>, Day)>, person: Person, sent: Body<Choice>) -> Answer<Json<Me>> {
        let Choice { name, timezone, language, if_none } = sent.json(BODY).await?;
        let language = language.map(|typed| language_of(&typed)?.ok_or_else(no_language)).transpose()?;
        let name = name.map(|typed| name_in(&typed)).transpose()?;
        if name.is_none() && timezone.is_none() && language.is_none() {
            let message = "give \"name\", \"timezone\" (an IANA name such as \"Europe/Berlin\"), \"language\" (\"en\" or \"de\"), or more of them";
            return Err(Refusal::invalid("invalid_body", message));
        }
        if if_none.is_some() && language.is_none() {
            return Err(Refusal::invalid("invalid_body", "\"ifNone\" goes with \"language\""));
        }
        let zone = |typed: String| {
            let unknown = || format!("\"{}\" is not a time zone; use an IANA name such as \"Europe/Berlin\"", first_units(&typed, 64));
            Zone::named(&typed).ok_or_else(|| Refusal::invalid("invalid_timezone", unknown()))
        };
        let timezone = timezone.map(zone).transpose()?;
        let account = Arc::clone(&person.account);
        let choose = Arc::clone(&this.kit).change_all(move |everyone| {
            person.still(everyone)?;
            let moves = match timezone {
                Some(zone) => everyone.set_timezone(&person.account, zone.name())?,
                None => false,
            };
            if let Some(language) = language {
                everyone.set_language(&person.id, language.as_str(), if_none == Some(true))?;
            }
            if let Some(name) = name {
                everyone.rename(&person.id, &name)?;
                let (live, page) = (this.kit.live.clone(), Topic::Page(Arc::clone(&person.id)));
                everyone.after(move || live.tell(&page, &Event::changed("page")));
            }
            Ok((moves, this.me(everyone, &person.account, &person.id)?))
        });
        let (moves, me) = choose.await?;
        if moves {
            // What is due at an hour of the account's day, such as a routine, is due at another moment now.
            day.zone_changed(&account).await?;
        }
        Ok(Json(me))
    }

    /// The person accepts the terms of use that their page showed them, also while they act for a page account.
    async fn accept_terms(State(this): State<Arc<Self>>, person: Person, sent: Body<Accepted>) -> Answer<Json<Me>> {
        let no_terms = || Refusal::missing("no_terms", NO_TERMS);
        if this.texts.terms.is_none() {
            return Err(no_terms());
        }
        let Accepted { terms } = sent.json(BODY).await?;
        let hash = this.accepts(&terms)?.ok_or_else(no_terms)?;
        let accept = Arc::clone(&this.kit).change_all(move |everyone| {
            person.still(everyone)?;
            let before = everyone.choices(&person.id)?.and_then(|choices| choices.terms);
            everyone.accept_terms(&person.id, &hash)?;
            if before.is_none_or(|before| before.hash != hash) {
                this.tell_operators(everyone);
                let (live, pages) = (this.kit.live.clone(), Topic::Account(Arc::clone(&person.id)));
                everyone.after(move || live.tell(&pages, &Event::changed("notices")));
            }
            this.me(everyone, &person.account, &person.id)
        });
        accept.await.map(Json)
    }

    /// Deletes the account of whoever asks, for good.
    async fn delete_me(State(this): State<Arc<Self>>, person: Person, asks: Asks, sent: Body<Sure>) -> Answer<(StatusCode, Confirmed, WithCookies<Json<IsDeleted>>)> {
        if person.account != person.id {
            return Err(Refusal::conflict("acting_as_page", "you are acting for a page account: stop acting for it first, then delete your own account"));
        }
        let sure = sent.json_if_any(LEAVING).await?;
        let (kit, id) = (Arc::clone(&this.kit), Arc::clone(&person.id));
        let handle = kit.look_at_all(move |everyone| everyone.handle(&id)?.ok_or_else(not_signed_in)).await?;
        if !sure.is_of(&handle) {
            return Err(Refusal::invalid("handle_mismatch", "type your own handle to delete your account"));
        }
        if kit.settings.is_run_by(&handle) {
            let message = "an administrator of this server is not deleted from the page: whoever runs the server takes the handle out of ADMINS first, or uses the admin CLI";
            return Err(Refusal::conflict("administrator", message));
        }
        let with = With::These(sure.with());
        let confirmed = kit.confirm(asks, sure.password, Place::Account).await?;
        let (cookie, marks) = (kit.session.forget(), Arc::clone(&kit));
        let delete = kit.change_all(move |everyone| {
            person.still(everyone)?;
            deletion::mark(&marks, everyone, &person.id, &Asker::Person, &with)?.map_err(|refused| match refused {
                Refused::LastManager { page_accounts } => {
                    let message = "you are the last manager of page accounts, which are deleted with your account: name them to go on";
                    Refusal::conflict("last_manager", message).beside("pageAccounts", page_accounts)
                }
                Refused::Deleting => Refusal::conflict("deleting", "this account is being deleted already"),
                _ => not_signed_in(),
            })
        });
        delete.await?;
        Ok((StatusCode::ACCEPTED, confirmed, (AppendHeaders(vec![(SET_COOKIE, cookie)]), Json(IsDeleted::FROM_NOW_ON))))
    }

    /// What `person` is told while their session acts for `account`, which is mostly themselves.
    pub fn me(&self, everyone: &Everyone<'_>, account: &str, person: &str) -> Answer<Me> {
        let user = everyone.account(account)?.ok_or_else(not_signed_in)?;
        let actor = everyone.account(person)?.ok_or_else(not_signed_in)?;
        let choices = everyone.choices(person)?.ok_or_else(not_signed_in)?;
        let timezone = everyone.choices(account)?.and_then(|choices| choices.timezone);
        let on_server = OnServer {
            admin: self.kit.settings.is_run_by(&actor.handle),
            onboarding: first_visit::stage(everyone, account)?,
            address: everyone.address(person)?.map(|address| address.display),
            server: self.here.to_string(),
            other_servers: self.kit.settings.other_servers,
            no_password: !choices.has_password,
            no_builder: !choices.builder,
            plain_chat: !self.models.offers(everyone, person)?.is_empty(),
            workspace_mode: user.workspace_mode,
            terms: self.texts.to_accept(&choices).map(|(_, why)| why),
        };
        let acting = (account != person).then(|| Acting { kind: user.kind, actor: actor.into() });
        Ok(Me { user: user.into(), timezone, language: choices.language, acting, on_server: Some(on_server) })
    }
}
