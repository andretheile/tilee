//! A new password for somebody who cannot sign in: with the code that their e-mail address was sent, or with a link from
//! the administrator. Either way it ends every other way into the account, and signs the person in.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::{AppendHeaders, IntoResponse, Json};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::secrets::hash;
use tilee_kit::{Answer, Everyone, Password, Refusal, Routes, Sent, Who};
use tilee_rules::mails::{Ended, Mail, SetWith};
use tilee_storage::{Moved, PasswordSet, State as Standing};

use crate::codes::{Claim, Codes, Wants, Whose, no_challenge};
use crate::entry::{Entry, FromOutside, SignedIn, Way, suspended};
use crate::passwords::{Chosen, Passwords};

const BODY: usize = 16 * 1024;

/// News: a person has a new password, and nothing that got into their account before does so any more. No session, app
/// or connector does, and no workspace of their own.
#[derive(Debug)]
pub struct NewPassword {
    pub account: Arc<str>,
    /// The board came back to the hub, as it was in the person's own workspace.
    pub moved: Option<Moved>,
}

struct NewPasswords {
    entry: Arc<Entry>,
    passwords: Arc<Passwords>,
    codes: Arc<Codes>,
}

#[derive(Deserialize)]
struct New {
    #[serde(default)]
    password: Password,
}

/// `/api/password-reset` with a code, and `/api/password-resets/{code}` with a link.
pub(crate) fn routes(entry: &Arc<Entry>, passwords: &Arc<Passwords>, codes: &Arc<Codes>) -> Routes {
    let all = Arc::new(NewPasswords { entry: Arc::clone(entry), passwords: Arc::clone(passwords), codes: Arc::clone(codes) });
    Routes::new().at("/api/password-reset", Who::ANYBODY, post(NewPasswords::with_code).with_state(Arc::clone(&all))).at(
        "/api/password-resets/{code}",
        Who::ANYBODY,
        get(NewPasswords::show_link).post(NewPasswords::with_link).with_state(all),
    )
}

impl NewPasswords {
    async fn with_code(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap, sent: Sent) -> Answer<impl IntoResponse> {
        let proven = this.codes.proven(&headers)?;
        let Wants::NewPassword(Some(Whose { person, .. })) = proven.claim.wants.clone() else { return Err(no_challenge()) };
        let New { password } = sent.json(BODY).await?;
        let password = this.passwords.hash(Chosen::read(&password)?).await?;
        let (entry, codes) = (Arc::clone(&this.entry), Arc::clone(&this.codes));
        let signed_in = this.set(move |everyone| {
            let Claim { address, language, .. } = &proven.claim;
            // Since the code was sent the address may have become another's, and the account may have been suspended.
            let is_theirs = everyone.person_at(&address.lookup())?.is_some_and(|now| *now == *person) && everyone.state(&person)? == Standing::Served;
            let set = if is_theirs { everyone.set_password(&person, &password)? } else { None }.ok_or_else(no_challenge)?;
            if let Some(account) = everyone.account(&person)? {
                let ended = Ended::of(set.passkeys_removed, set.identities_removed);
                let language = entry.language(everyone, &person)?.unwrap_or(*language);
                entry.post.send(everyone, address, language, &Mail::PasswordSet { handle: &account.handle, with: SetWith::Code(ended) })?;
            }
            codes.use_up(&proven).then_some((person, set)).ok_or_else(no_challenge)
        });
        Ok((AppendHeaders([this.codes.forget()]), signed_in.await?))
    }

    async fn show_link(State(this): State<Arc<Self>>, Path(code): Path<String>) -> Answer<Json<Value>> {
        let find = this.entry.kit.look_at_all(move |everyone| Ok(everyone.reset(&hash(&code))?.map(|person| everyone.account(&person)).transpose()?.flatten()));
        let handle = find.await?.map(|account| account.handle);
        Ok(Json(json!({ "valid": handle.is_some(), "handle": handle })))
    }

    async fn with_link(State(this): State<Arc<Self>>, Path(code): Path<String>, sent: Sent) -> Answer<SignedIn> {
        /// The person whom the link is for, if they may sign in.
        fn person(everyone: &Everyone<'_>, code: &str) -> Answer<Arc<str>> {
            let invalid = || Refusal::missing("invalid_reset", "this link is not valid: it may have been used or have expired");
            let person = everyone.reset(code)?.ok_or_else(invalid)?;
            if everyone.state(&person)? == Standing::Suspended { Err(suspended()) } else { Ok(person.into()) }
        }
        let code = hash(&code);
        let asked = code.clone();
        // Before the password is hashed, so that nobody has that done without a link.
        this.entry.kit.look_at_all(move |everyone| person(everyone, &asked)).await?;
        let New { password } = sent.json(BODY).await?;
        let password = this.passwords.hash(Chosen::read(&password)?).await?;
        let entry = Arc::clone(&this.entry);
        let signed_in = this.set(move |everyone| {
            let person = person(everyone, &code)?;
            let set = everyone.finish_reset(&code, &password)?.ok_or_else(suspended)?;
            if let Some(ended) = Ended::of(set.passkeys_removed, set.identities_removed) {
                entry.tell(everyone, &person, |handle| Mail::PasswordSet { handle, with: SetWith::Link(ended) })?;
            }
            Ok((person, set))
        });
        signed_in.await
    }

    /// Has `set` give somebody a new password, and signs them in.
    async fn set(&self, set: impl FnOnce(&Everyone<'_>) -> Answer<(Arc<str>, PasswordSet)> + Send + 'static) -> Answer<SignedIn> {
        let entry = Arc::clone(&self.entry);
        let set = self.entry.kit.change_all(move |everyone| {
            let (account, PasswordSet { moved, .. }) = set(everyone)?;
            let signed_in = entry.begin_session(everyone, &account, Way::Code)?.ok_or_else(suspended)?;
            let (kit, news) = (Arc::clone(&entry.kit), NewPassword { account: Arc::clone(&account), moved });
            everyone.after(move || kit.tell(&news));
            Ok((account, signed_in))
        });
        let (person, signed_in) = set.await?;
        self.entry.kit.end_those_who_may_not(Some(&person)).await;
        Ok(signed_in)
    }
}
