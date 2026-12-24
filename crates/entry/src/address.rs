//! The e-mail address of a person who is signed in: it is theirs once they typed the code that it was sent. While they act
//! for a page account it is about them and not about that account, which has none.

use std::sync::Arc;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Json};
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};
use tilee_kit::clients::Client;
use tilee_kit::live::{Event, Topic};
use tilee_kit::{Answer, Asks, Password, Place, Refusal, Routes, Sent, Who};
use tilee_rules::email::EmailAddress;
use tilee_rules::mails::Mail;
use tilee_storage::{NewAddress, Refusal as Refused};

use crate::codes::{Claim, Codes, Holder, Shown, Wants, Whose, no_challenge};
use crate::entry::{Entry, FromOutside, Person, address_of, language_of, not_signed_in};

const BODY: usize = 16 * 1024;

struct Addresses {
    entry: Arc<Entry>,
    codes: Arc<Codes>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct New {
    address: Value,
    password: Password,
    language: Value,
}

/// `/api/me/address`
pub(crate) fn routes(entry: &Arc<Entry>, codes: &Arc<Codes>) -> Routes {
    let all = Arc::new(Addresses { entry: Arc::clone(entry), codes: Arc::clone(codes) });
    Routes::new()
        .at("/api/me/address", Who::PERSON, post(Addresses::ask).with_state(Arc::clone(&all)))
        .at("/api/me/address/resend", Who::PERSON, post(Addresses::ask_again).with_state(Arc::clone(&all)))
        .at("/api/me/address/verify", Who::PERSON, post(Addresses::prove).with_state(all))
}

impl Addresses {
    async fn ask(State(this): State<Arc<Self>>, _: FromOutside, person: Person, asks: Asks, sent: Sent) -> Answer<impl IntoResponse> {
        this.codes.can_be_sent()?;
        let New { address, password, language } = sent.json(BODY).await?;
        let (address, language, from) = (address_of(&address)?, language_of(&language)?, asks.client);
        let confirmed = this.entry.kit.confirm(asks, password, Place::Address).await?;
        let (entry, holder) = (Arc::clone(&this.entry), Holder::Session(Arc::clone(&person.session)));
        let shown = this.codes.send(holder, from, move |everyone| {
            // The session may have ended while the password was checked.
            person.still(everyone)?;
            if everyone.address(&person.id)?.is_some_and(|now| now.lookup == address.lookup()) {
                return Err(Refusal::conflict("same_address", "this is your address already"));
            }
            let language = language.map_or_else(|| entry.language(everyone, &person.id), |language| Ok(Some(language)))?.unwrap_or_default();
            let handle = everyone.account(&person.id)?.ok_or_else(not_signed_in)?.handle;
            Ok(Claim { wants: Wants::Address(Whose { person: person.id, handle }), address, language })
        });
        let Shown { address, expires_at, resend_at, sends_left, .. } = shown.await?;
        let started = json!({ "address": address, "expiresAt": expires_at, "resendAt": resend_at, "sendsLeft": sends_left });
        Ok((StatusCode::ACCEPTED, confirmed, Json(started)))
    }

    async fn ask_again(State(this): State<Arc<Self>>, _: FromOutside, person: Person) -> Answer<impl IntoResponse> {
        this.codes.send_again(Holder::Session(person.session)).await
    }

    async fn prove(State(this): State<Arc<Self>>, _: FromOutside, person: Person, from: Client, sent: Sent) -> Answer<Json<Value>> {
        let typed = sent.json(BODY).await?;
        let proven = this.codes.check(Holder::Session(Arc::clone(&person.session)), &typed, from)?;
        // Whatever comes of it, the code was for this one time.
        if !this.codes.use_up(&proven) {
            return Err(no_challenge());
        }
        let Claim { address, language, .. } = proven.claim;
        let shown = address.to_string();
        let entry = Arc::clone(&this.entry);
        let change = this.entry.kit.change_all(move |everyone| {
            person.still(everyone)?;
            let earlier = everyone.set_address(&person.id, &NewAddress::from(&address))?.map_err(|refused| match refused {
                Refused::AddressTaken => Refusal::conflict("address_taken", "this address belongs to another account"),
                _ => Refusal::forbidden("not_a_person", "only a person has an address"),
            })?;
            // The earlier one hears of it, and not which the new one is.
            let earlier = earlier.and_then(|earlier| EmailAddress::read(&earlier.display)).filter(|earlier| *earlier != address);
            if let (Some(earlier), Some(account)) = (earlier, everyone.account(&person.id)?) {
                let language = entry.language(everyone, &person.id)?.unwrap_or(language);
                entry.post.send(everyone, &earlier, language, &Mail::AddressChanged { handle: &account.handle, masked: &address.masked() })?;
            }
            // The one that asks for an address goes.
            let live = entry.kit.live.clone();
            everyone.after(move || live.tell(&Topic::Account(person.id), &Event::changed("notices")));
            Ok(())
        });
        change.await?;
        Ok(Json(json!({ "address": shown })))
    }
}
