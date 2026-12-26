//! The picture that a person puts behind their board: one for each account, `users/<account>/assets/background` with what
//! it is beside it in `background.json`. It is never in the workspace, so it is no part of the board's history.
//!
//! Whoever sees it gets it from the tiles' address, never from the page's, and only as the picture that it is.

mod form;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::Response;
use axum::routing::{get, put};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tilee_kit::live::{Event, Topic};
use tilee_kit::typed::{self, Done, Methods};
use tilee_kit::{Answer, Caller, Kit, Refusal, Routes, Sent, Who, secrets};

use crate::Backdrop;
use crate::door::file_headers;
use crate::instead::Instead;

const FILE: &str = "background";
const ABOUT: &str = "background.json";
const MOST_BYTES: usize = 5 * 1024 * 1024;

/// How long one may take to come in: so large a picture over a phone's slow connection.
const WHOLE: Duration = Duration::from_mins(3);

/// Clones are the same one.
#[derive(Clone)]
pub(crate) struct Background(Arc<Kit>);

/// `background.json`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Picture {
    #[serde(rename = "type")]
    media_type: String,
    bytes: u64,
    updated_at: String,
    /// Another one for each picture, so that a new one has a new address.
    version: String,
}

impl Background {
    pub fn new(kit: &Arc<Kit>) -> Self {
        Self(Arc::clone(kit))
    }

    /// What a person asks of their own.
    pub fn routes(&self) -> Routes {
        if self.0.settings.is_local() {
            return Routes::new();
        }
        Routes::new().at("/api/assets", Who::PERSON, typed::get(own).with_state(self.clone())).at(
            "/api/assets/background",
            Who::PERSON,
            // A picture is sent as it is, so that its type says nothing of it.
            Methods::from(put(give)).delete(take_away).with_state(self.clone()),
        )
    }

    /// The picture itself, at the tiles' address.
    pub fn picture(&self) -> Routes {
        Routes::new().at("/a/{account}/{picture}", Who::SERVICE, get(picture).with_state(self.clone()))
    }

    /// An account's picture, if it has one.
    pub async fn of(&self, account: &str) -> Answer<Option<Picture>> {
        let Ok(about) = tokio::fs::read(self.folder(account)?.join(ABOUT)).await else { return Ok(None) };
        Ok(serde_json::from_slice(&about).ok())
    }

    /// Where whoever sees the board finds it, for half a day.
    fn address(&self, account: &str, Picture { version, .. }: &Picture) -> String {
        format!("{}/a/{account}/background?v={version}&t={}", self.0.settings.tiles, self.0.ticket(&ticket_for(account, FILE, version)))
    }

    pub async fn backdrop(&self, account: &str) -> Answer<Option<Backdrop>> {
        Ok(self.of(account).await?.map(|picture| Backdrop { address: self.address(account, &picture), version: picture.version }))
    }

    fn folder(&self, account: &str) -> Answer<PathBuf> {
        let folder = tilee_disk::account_folder(&self.0.settings.data_dir, account).map_err(|_| Refusal::impossible("the id of an account names a folder"))?;
        Ok(folder.join("assets"))
    }

    /// Has the pages of an account look for its picture again.
    fn tell(&self, account: &Arc<str>) {
        self.0.live.tell(&Topic::Account(Arc::clone(account)), &Event::changed("assets"));
    }
}

impl From<form::Fault> for Refusal {
    fn from(fault: form::Fault) -> Self {
        let (status, code) = match fault {
            form::Fault::Unsupported => (StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_image"),
            form::Fault::Invalid(_) => (StatusCode::BAD_REQUEST, "invalid_image"),
            form::Fault::Large { .. } => (StatusCode::PAYLOAD_TOO_LARGE, "image_too_large"),
        };
        Self::new(status, code, fault.to_string())
    }
}

fn ticket_for(account: &str, picture: &str, version: &str) -> String {
    format!("asset\n{account}\n{picture}\n{version}")
}

/// The picture behind the person's board.
#[derive(Serialize, JsonSchema)]
#[schemars(rename = "AssetsResponse")]
struct Own {
    background: Option<Behind>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[schemars(inline)]
struct Behind {
    url: String,
    updated_at: String,
    bytes: u64,
}

async fn own(State(background): State<Background>, caller: Caller) -> Answer<Json<Own>> {
    let picture = background.of(&caller.account).await?;
    let behind = |picture: Picture| Behind { url: background.address(&caller.account, &picture), updated_at: picture.updated_at, bytes: picture.bytes };
    Ok(Json(Own { background: picture.map(behind) }))
}

async fn give(State(background): State<Background>, caller: Caller, sent: Sent) -> Answer<Json<Value>> {
    let too_large = || Refusal::new(StatusCode::PAYLOAD_TOO_LARGE, "image_too_large", "the picture may have at most 5 MB");
    let sent = sent.within(background.0.tuning.wait("upload", WHOLE));
    let bytes = sent.bytes(MOST_BYTES).await.map_err(|refusal| if refusal.status() == StatusCode::PAYLOAD_TOO_LARGE { too_large() } else { refusal })?;
    if bytes.is_empty() {
        return Err(Refusal::invalid("invalid_image", "send the picture as the body"));
    }
    let kit = &background.0;
    let folder = background.folder(&caller.account)?;
    let (data, now) = (kit.settings.data_dir.clone(), kit.clock.now());
    let (tells, account) = (background.clone(), Arc::clone(&caller.account));
    // Two at once would leave the picture of the one with what is said of the other, so they are one after the other.
    let keeps = kit.change_as(&caller, move |own| {
        let kind = form::read(&bytes)?.media_type();
        tilee_disk::make_real_dirs(&data, &folder).map_err(std::io::Error::other)?;
        let picture = Picture { media_type: kind.to_owned(), bytes: bytes.len() as u64, updated_at: now.to_string(), version: secrets::random::<9>() };
        tilee_disk::replace(&folder.join(FILE), &bytes)?;
        tilee_disk::replace(&folder.join(ABOUT), &serde_json::to_vec(&picture)?)?;
        own.after(move || tells.tell(&account));
        Ok(picture.updated_at)
    });
    Ok(Json(json!({ "updatedAt": keeps.await? })))
}

async fn take_away(State(background): State<Background>, caller: Caller) -> Answer<Json<Done>> {
    let folder = background.folder(&caller.account)?;
    let (tells, account) = (background.clone(), Arc::clone(&caller.account));
    let takes = background.0.change_as(&caller, move |own| {
        if folder.join(ABOUT).is_file() {
            own.after(move || tells.tell(&account));
        }
        // What says that there is one goes first.
        tilee_disk::remove(&folder.join(ABOUT))?;
        Ok(tilee_disk::remove(&folder.join(FILE))?)
    });
    takes.await?;
    Ok(Json(Done::IT_IS))
}

#[derive(Deserialize)]
struct Signed {
    v: String,
    t: String,
}

async fn picture(
    State(background): State<Background>,
    asked: HeaderMap,
    Path((account, name)): Path<(String, String)>,
    signed: Result<Query<Signed>, QueryRejection>,
) -> Result<Response, Instead> {
    let kit = &background.0;
    let Ok(Query(Signed { v: version, t: ticket })) = signed else { return Err(Instead::NotValid) };
    if !kit.admits(&ticket, &ticket_for(&account, &name, &version)) {
        return Err(Instead::NotValid);
    }
    let whose = account.clone();
    let is_served = kit.look_at_all(move |everyone| Ok(everyone.state(&whose)? == tilee_storage::State::Served)).await?;
    let picture = background.of(&account).await?.filter(|picture| is_served && picture.version == version).ok_or(Instead::Nothing)?;
    let mut headers = file_headers("default-src 'none'; sandbox");
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    headers.insert(header::CONTENT_TYPE, HeaderValue::try_from(picture.media_type).map_err(|_| Instead::Nothing)?);
    Ok(tilee_web::send(&asked, &background.folder(&account)?.join(FILE), headers).await?)
}
