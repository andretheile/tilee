//! Who is signed in, as the page gets to know it.

use std::sync::Arc;

use axum::extract::State;
use axum::response::Json;
use rusqlite::OptionalExtension;
use serde::Serialize;
use tilee_kit::{Answer, By, Caller, Everyone, Refusal};
use tilee_storage::{Kind, LOCAL, Profile, WorkspaceMode};

use crate::entry::Entry;

/// The account that a session acts for, and what the page needs to know of it and of its person.
#[derive(Debug, Serialize)]
pub(crate) struct Me {
    user: Told,
    timezone: Option<String>,
    language: Option<String>,
    #[serde(flatten)]
    on_server: Option<OnServer>,
}

/// An account as everybody may know it.
#[derive(Debug, Serialize)]
struct Told {
    handle: String,
    name: String,
}

/// What there is on a server only. All of it but the first visit and the workspace is the person's who signed in, also
/// while they act for a page account.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OnServer {
    #[serde(flatten)]
    acting: Option<Acting>,
    /// They run this server.
    admin: bool,
    onboarding: Onboarding,
    address: Option<String>,
    /// This server's name, as it is in addresses.
    server: String,
    #[serde(skip_serializing_if = "is_not")]
    other_servers: bool,
    #[serde(skip_serializing_if = "is_not")]
    no_password: bool,
    #[serde(skip_serializing_if = "is_not")]
    no_builder: bool,
    workspace_mode: WorkspaceMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    terms: Option<TermsToAccept>,
}

/// While the session acts for a page account.
#[derive(Debug, Serialize)]
struct Acting {
    kind: Kind,
    actor: Told,
}

/// Whether the account has its first visit before it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
enum Onboarding {
    Agent,
    Done,
}

/// Why the person is to be told of the terms of use.
#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
enum TermsToAccept {
    /// They never accepted any.
    New,
    /// They accepted others than there are now.
    Changed,
}

#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde asks so")]
fn is_not(it: &bool) -> bool {
    !it
}

impl From<Profile> for Told {
    fn from(Profile { handle, name, .. }: Profile) -> Self {
        Self { handle, name }
    }
}

impl Entry {
    /// `GET /api/me`.
    pub async fn show_me(State(this): State<Arc<Self>>, caller: Caller) -> Answer<Json<Me>> {
        if caller.by == By::Local {
            let user = Told { handle: LOCAL.to_owned(), name: LOCAL.to_owned() };
            return Ok(Json(Me { user, timezone: None, language: None, on_server: None }));
        }
        let kit = Arc::clone(&this.kit);
        let me = kit.look_at_all(move |everyone| {
            let account = &caller.account;
            this.me(everyone, account, caller.person().unwrap_or(account))
        });
        me.await.map(Json)
    }

    /// What `person` is told while their session acts for `account`, which is mostly themselves.
    pub fn me(&self, everyone: &Everyone<'_>, account: &str, person: &str) -> Answer<Me> {
        let gone = || Refusal::unknown("not_signed_in", "sign in first");
        let user = everyone.account(account)?.ok_or_else(gone)?;
        let actor = everyone.account(person)?.ok_or_else(gone)?;
        let choices = everyone.choices(person)?.ok_or_else(gone)?;
        let timezone = everyone.choices(account)?.and_then(|choices| choices.timezone);
        let terms = match (&self.terms, &choices.terms) {
            (Some(now), Some(accepted)) if accepted.hash == *now => None,
            (Some(_), Some(_)) => Some(TermsToAccept::Changed),
            (Some(_), None) => Some(TermsToAccept::New),
            (None, _) => None,
        };
        let first_visit = "SELECT 1 FROM onboarding WHERE user_id = ? AND state = 'agent'";
        let is_first_visit = everyone.db().prepare_cached(first_visit)?.query_one([account], |_| Ok(())).optional()?.is_some();
        let on_server = OnServer {
            admin: self.kit.settings.admins.contains(&actor.handle),
            onboarding: if is_first_visit { Onboarding::Agent } else { Onboarding::Done },
            address: everyone.address(person)?.map(|address| address.display),
            server: self.here.to_string(),
            other_servers: self.kit.settings.other_servers,
            no_password: !choices.has_password,
            no_builder: !choices.builder,
            workspace_mode: user.workspace_mode,
            terms,
            acting: (account != person).then(|| Acting { kind: user.kind, actor: actor.into() }),
        };
        Ok(Me { user: user.into(), timezone, language: choices.language, on_server: Some(on_server) })
    }
}
