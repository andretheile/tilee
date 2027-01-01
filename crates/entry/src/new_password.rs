//! A new password. Somebody who cannot sign in sets it with the code that their e-mail address was sent, or with a link
//! from the administrator. Either way it ends every other way into the account, and signs the person in: no session, app
//! or connector gets in any more, and no workspace of their own, whose board comes back to the hub.
//!
//! Somebody who is signed in changes it with the one they have, which signs them out everywhere else and no more. Here they go
//! on with a new cookie: whoever had a copy of the old one is out too.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, header};
use axum::response::{AppendHeaders, Json};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::typed::{Body, Done, get, post};
use tilee_kit::{Answer, Asks, Confirmed, Everyone, Password, Place, Refusal, Routes, Who};
use tilee_rules::mails::{Ended, Mail, SetWith};
use tilee_storage::State as Standing;
use tilee_workspaces::MovedToHub;

use crate::codes::{Claim, Codes, Wants, Whose, no_challenge};
use crate::entry::{Entry, FromOutside, Person, SignedIn, Way, WithCookies, not_signed_in, suspended};
use crate::passwords::{Chosen, Passwords};
use crate::store::ways_in::{self, PasswordSet};

const BODY: usize = 16 * 1024;

struct NewPasswords {
    entry: Arc<Entry>,
    passwords: Arc<Passwords>,
    codes: Arc<Codes>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(rename = "NewPassword")]
struct New {
    #[serde(default)]
    #[schemars(!default)]
    password: Password,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(default)]
#[schemars(rename = "ChangedPassword", !default)]
struct Change {
    /// The one that they have, where they have one.
    #[schemars(default)]
    password: Password,
    new: Password,
    /// The device that they are at, by the id it has among those of the account, if it shows notifications.
    device: Option<String>,
}

/// What is known of a link before a password is set with it.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "ResetLink")]
struct Link {
    valid: bool,
    /// The account that it is for.
    handle: Option<String>,
}

/// `/api/password-reset` with a code, `/api/password-resets/{code}` with a link, and `/api/me/password` with the one they
/// have.
pub(crate) fn routes(entry: &Arc<Entry>, passwords: &Arc<Passwords>, codes: &Arc<Codes>) -> Routes {
    let all = Arc::new(NewPasswords { entry: Arc::clone(entry), passwords: Arc::clone(passwords), codes: Arc::clone(codes) });
    Routes::new()
        .at("/api/password-reset", Who::ANYBODY, post(NewPasswords::with_code).with_state(Arc::clone(&all)))
        .at("/api/password-resets/{code}", Who::ANYBODY, get(NewPasswords::show_link).post(NewPasswords::with_link).with_state(Arc::clone(&all)))
        .at("/api/me/password", Who::PERSON, post(NewPasswords::with_the_old_one).with_state(all))
}

impl NewPasswords {
    async fn with_code(State(this): State<Arc<Self>>, _: FromOutside, headers: HeaderMap, sent: Body<New>) -> Answer<WithCookies<SignedIn>> {
        let proven = this.codes.proven(&headers)?;
        let Wants::NewPassword(Some(Whose { person, .. })) = proven.claim.wants.clone() else { return Err(no_challenge()) };
        let New { password } = sent.json(BODY).await?;
        let password = this.passwords.hash(Chosen::read(&password)?).await?;
        let (entry, codes) = (Arc::clone(&this.entry), Arc::clone(&this.codes));
        let signed_in = this.set(move |everyone| {
            let Claim { address, language, .. } = &proven.claim;
            // Since the code was sent the address may have become another's, and the account may have been suspended.
            let is_theirs = ways_in::person_at(everyone, &address.lookup())?.is_some_and(|now| *now == *person) && everyone.state(&person)? == Standing::Served;
            let set = if is_theirs { ways_in::set_password(everyone, &person, &password)? } else { None }.ok_or_else(no_challenge)?;
            if let Some(account) = everyone.account(&person)? {
                let ended = Ended::of(set.passkeys_removed, set.identities_removed);
                let language = entry.language(everyone, &person)?.unwrap_or(*language);
                entry.post.send(everyone, address, language, &Mail::PasswordSet { handle: &account.handle, with: SetWith::Code(ended) })?;
            }
            codes.use_up(&proven).then_some((person, set)).ok_or_else(no_challenge)
        });
        Ok((AppendHeaders(vec![this.codes.forget()]), signed_in.await?))
    }

    async fn show_link(State(this): State<Arc<Self>>, Path(code): Path<String>) -> Answer<Json<Link>> {
        let find = this.entry.kit.look_at_all(move |everyone| Ok(ways_in::reset(everyone, &hash(&code))?.map(|person| everyone.account(&person)).transpose()?.flatten()));
        let handle = find.await?.map(|account| account.handle);
        Ok(Json(Link { valid: handle.is_some(), handle }))
    }

    async fn with_link(State(this): State<Arc<Self>>, Path(code): Path<String>, sent: Body<New>) -> Answer<SignedIn> {
        /// The person whom the link is for, if they may sign in.
        fn person(everyone: &Everyone<'_>, code: &str) -> Answer<Arc<str>> {
            let invalid = || Refusal::missing("invalid_reset", "this link is not valid: it may have been used or have expired");
            let person = ways_in::reset(everyone, code)?.ok_or_else(invalid)?;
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
            let set = ways_in::finish_reset(everyone, &code, &password)?.ok_or_else(suspended)?;
            if let Some(ended) = Ended::of(set.passkeys_removed, set.identities_removed) {
                entry.tell(everyone, &person, |handle| Mail::PasswordSet { handle, with: SetWith::Link(ended) })?;
            }
            Ok((person, set))
        });
        signed_in.await
    }

    async fn with_the_old_one(State(this): State<Arc<Self>>, _: FromOutside, person: Person, asks: Asks, sent: Body<Change>) -> Answer<(Confirmed, WithCookies<Json<Done>>)> {
        let Change { password, new, device } = sent.json(BODY).await?;
        let chosen = Chosen::read(&new)?;
        let confirmed = this.entry.kit.confirm(asks, password, Place::Password).await?;
        let new = this.passwords.hash(chosen).await?;
        let (entry, id, session) = (Arc::clone(&this.entry), Arc::clone(&person.id), Arc::clone(&person.session));
        let secret = random_secret();
        let renewed = hash(&secret);
        let change = this.entry.kit.change_all(move |everyone| {
            // It may have ended while the password was checked.
            person.still(everyone)?;
            if !ways_in::change_password(everyone, &person.id, &new, &person.session, &renewed, device.as_deref())? {
                return Err(not_signed_in());
            }
            entry.tell(everyone, &person.id, |handle| Mail::PasswordSet { handle, with: SetWith::TheOldOne })
        });
        change.await?;
        this.entry.kit.end_those_before_renewal(&id, &session).await;
        let cookie = this.entry.kit.session.keep(&secret);
        Ok((confirmed, (AppendHeaders(vec![(header::SET_COOKIE, cookie)]), Json(Done::IT_IS))))
    }

    /// Has `set` give somebody a new password, and signs them in.
    async fn set(&self, set: impl FnOnce(&Everyone<'_>) -> Answer<(Arc<str>, PasswordSet)> + Send + 'static) -> Answer<SignedIn> {
        let entry = Arc::clone(&self.entry);
        let set = self.entry.kit.change_all(move |everyone| {
            let (account, PasswordSet { moved, .. }) = set(everyone)?;
            let signed_in = entry.begin_session(everyone, &account, Way::Code)?.ok_or_else(suspended)?;
            if let Some(back) = moved.and_then(|moved| moved.back) {
                let (kit, news) = (Arc::clone(&entry.kit), MovedToHub { account: Arc::clone(&account), back });
                everyone.after(move || kit.tell(&news));
            }
            Ok((account, signed_in))
        });
        let (person, signed_in) = set.await?;
        self.entry.kit.end_those_who_may_not(Some(&person)).await;
        Ok(signed_in)
    }
}
