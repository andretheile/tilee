//! Accounts for a test, made in one step and as they are long after: past their first visit.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use scrypt::{Params, scrypt};
use serde::Deserialize;
use serde_json::json;
use tilee_kit::secrets::{hash, random_secret};
use tilee_kit::{Everyone, Kit, Refusal};
use tilee_storage::joining::{NewAddress, NewInvitation, NewPerson as Joining, NewWorkspace};
use tilee_storage::{Profile, WorkspaceMode};
use tokio::task::spawn_blocking;

use crate::{Refused, Told, Trial};

#[derive(Deserialize)]
pub struct NewPerson {
    handle: String,
    name: String,
    /// Left out: one that nobody knows.
    password: Option<String>,
    /// A confirmed address.
    address: Option<String>,
}

#[derive(Deserialize)]
pub struct Of {
    handle: String,
}

#[derive(Deserialize)]
pub struct Moves {
    handle: String,
    to: WorkspaceMode,
}

pub async fn person(State(trial): State<Arc<Trial>>, Path(id): Path<u64>, Json(new): Json<NewPerson>) -> Told {
    let kit = Arc::clone(trial.hub(id)?.0.kit());
    let drawn = Arc::clone(&kit);
    // Not on the thread of what is between the accounts, as it takes a while.
    let password = match new.password.clone() {
        Some(password) => spawn_blocking(move || kept(&password)).await.expect("hashing does not panic"),
        None => "nobody knows it".to_owned(),
    };
    let session = kit.change_all(move |everyone| Ok(make(&drawn, everyone, &new, &password)));
    Ok(Json(json!({ "session": session.await?? })))
}

fn make(kit: &Kit, everyone: &Everyone<'_>, NewPerson { handle, name, address, .. }: &NewPerson, password: &str) -> Result<String, Refused> {
    let code = hash(&random_secret());
    let invitation = NewInvitation { id: hash(&code), code, handle: None, note: None, made_by: None, places: 1_000_000, listed: false };
    everyone.invite(&invitation).map_err(Refusal::from)?.map_err(refused)?;
    let mut person = Joining {
        id: String::new(),
        handle: handle.clone(),
        name: name.clone(),
        password: password.to_owned(),
        language: None,
        timezone: None,
        terms: None,
        address: address.as_ref().map(|address| NewAddress { lookup: address.to_lowercase(), display: address.clone() }),
        identity: None,
    };
    // Its workspace is one that the server makes, as an invitation's always is, and nobody leads it through the first steps.
    let workspace = NewWorkspace { places: None, onboarding: false, job: None };
    let mut drawn = 0;
    let account = loop {
        person.id = kit.tuning.account_number(handle, drawn);
        match everyone.accept(&invitation.code, &person, Some(&workspace)).map_err(Refusal::from)? {
            // The number is another account's still.
            Err(tilee_storage::Refusal::IdTaken) => drawn += 1,
            made => break made.map_err(refused)?.id,
        }
    };
    begin_session(everyone, &account)
}

pub async fn session(State(trial): State<Arc<Trial>>, Path(id): Path<u64>, Json(Of { handle }): Json<Of>) -> Told {
    let (hub, _) = trial.hub(id)?;
    let session = hub.kit().change_all(move |everyone| Ok(known(everyone, &handle).and_then(|account| begin_session(everyone, &account.id))));
    Ok(Json(json!({ "session": session.await?? })))
}

/// Moves an account's workspace, as the ways of the page do in the end. On the hub it has a board from the first moment.
pub async fn workspace(State(trial): State<Arc<Trial>>, Path(id): Path<u64>, Json(Moves { handle, to }): Json<Moves>) -> Told {
    let (hub, _) = trial.hub(id)?;
    let moved = hub.kit().change_all(move |everyone| {
        let moved = known(everyone, &handle).and_then(|account| {
            everyone.move_workspace(&account.id, to).map_err(Refusal::from)?;
            Ok(account.id)
        });
        Ok(moved)
    });
    let account = moved.await??;
    if to == WorkspaceMode::Hub {
        hub.boards().begin(&account).await;
    }
    Ok(Json(json!({})))
}

/// What is kept of a password, with a salt of its own and with the work that the hub does for one: nobody tells an account
/// made here from another, neither by what is kept nor by how long it takes to sign in to it.
fn kept(password: &str) -> String {
    let (salt, mut key) = (random_secret(), [0; 64]);
    let salt = salt.as_bytes();
    let work = Params::new(15, 8, 1).expect("these are in scrypt's bounds");
    scrypt(password.as_bytes(), salt, &work, &mut key).expect("the key has a length that scrypt gives");
    format!("scrypt$32768$8$1${}${}", URL_SAFE_NO_PAD.encode(salt), URL_SAFE_NO_PAD.encode(key))
}

fn begin_session(everyone: &Everyone<'_>, account: &str) -> Result<String, Refused> {
    let secret = random_secret();
    match everyone.start_session(account, &hash(&secret)).map_err(Refusal::from)? {
        true => Ok(secret),
        false => Err(Refused::wrong(format!("nobody can sign in to {account} now"))),
    }
}

fn known(everyone: &Everyone<'_>, handle: &str) -> Result<Profile, Refused> {
    everyone.called(handle).map_err(Refusal::from)?.ok_or_else(|| Refused::wrong(format!("there is no account {handle}")))
}

fn refused(why: tilee_storage::Refusal) -> Refused {
    Refused::wrong(format!("{why:?}"))
}
