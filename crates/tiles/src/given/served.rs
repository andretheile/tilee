//! What was given, at the tiles' address: `/f/<sealed>`. An address is made for one who looks and for one file, and whether
//! they may still have it is asked each time.
//!
//! A picture is shown in the frame of its tile or in the chat, never as a page of its own. Anything else is a file that a
//! browser saves and never shows, as it can be anything.

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::get;
use serde::{Deserialize, Serialize};
use tilee_boards::{Address, TileId};
use tilee_kit::clients::Client;
use tilee_kit::{Answer, Refusal, Routes, Who};
use tilee_storage::State as Stands;

use super::kept::File;
use super::{Given, name};
use crate::door::file_headers;
use crate::instead::TOO_OFTEN;

const PURPOSE: &str = "given";
const DESTINATION: HeaderName = HeaderName::from_static("sec-fetch-dest");
/// What a browser asks for that puts it into a page.
const FRAMES: [&str; 5] = ["iframe", "frame", "object", "embed", "fencedframe"];

/// What is sealed.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "k")]
pub(super) enum Sealed {
    /// A file of the chat, for as long as this session acts for its account.
    #[serde(rename = "cf")]
    OfChat {
        #[serde(rename = "o")]
        account: Arc<str>,
        id: String,
        #[serde(rename = "s")]
        session: Arc<str>,
    },
    /// A picture, for the one whom the tile's document at that address is for.
    #[serde(rename = "wp")]
    OfTile {
        id: String,
        #[serde(flatten)]
        shown: Address,
    },
}

enum Refused {
    /// The address was not made here, or it holds no longer.
    NotValid,
    Nothing,
    /// It is not for this use.
    NotSo(&'static str),
    TooOften,
    Broke(Refusal),
}

impl From<Refusal> for Refused {
    fn from(refusal: Refusal) -> Self {
        Self::Broke(refusal)
    }
}

impl Given {
    pub fn served(self: &Arc<Self>) -> Routes {
        Routes::new().at("/f/{sealed}", Who::SERVICE, get(file).with_state(Arc::clone(self)))
    }

    /// The addresses of a tile's pictures by their keys, for the one whom the document at `shown` is for. They stay the same
    /// for an hour, and so does the document that has them.
    pub async fn addresses(&self, shown: &Address, tile: TileId) -> Answer<BTreeMap<String, String>> {
        let pictures = self.kept.pictures(tile).await?;
        let address = |id| self.address_of(&Sealed::OfTile { id, shown: shown.clone() });
        Ok(pictures.into_iter().map(|(key, id)| (key, address(id))).collect())
    }

    pub(super) fn address_of(&self, sealed: &Sealed) -> String {
        format!("{}/f/{}", self.kit.settings.tiles.as_str(), self.kit.seal_steadily(PURPOSE, sealed))
    }

    async fn serve(&self, client: Client, uri: &Uri, asked: &HeaderMap) -> Result<Response, Refused> {
        // With a query a browser would fetch a picture again that it has.
        let sealed = uri.path().strip_prefix("/f/").filter(|_| uri.query().is_none()).ok_or(Refused::Nothing)?;
        let (account, file) = self.find(self.kit.unseal(PURPOSE, sealed).ok_or(Refused::NotValid)?).await?;
        let wants = asked.get(DESTINATION).and_then(|wants| wants.to_str().ok()).unwrap_or_default().trim().to_ascii_lowercase();
        if file.is_picture && wants == "document" {
            return Err(Refused::NotSo("A picture is shown on its board or in the chat, not on its own."));
        }
        if !file.is_picture && FRAMES.contains(&&*wants) {
            return Err(Refused::NotSo("A file cannot be shown inside a frame."));
        }
        // Counted apart from what is refused, so that nonsense which a tile asks for takes nothing from the pictures of
        // whoever looks at it.
        self.served.take(client, self.kit.clock.now()).map_err(|_| Refused::TooOften)?;
        let sent = tilee_web::send(asked, &self.kept.path(&account, &file.id)?, headers(&file)).await;
        sent.map_err(|refusal| if refusal.status() == StatusCode::NOT_FOUND { Refused::Nothing } else { refusal.into() })
    }

    /// Whose file it is and what is known of it, if whoever has the address may still have it.
    async fn find(&self, sealed: Sealed) -> Result<(Arc<str>, File), Refused> {
        match sealed {
            Sealed::OfChat { account, id, session } => {
                let of = Arc::clone(&account);
                let look = self.kit.look_at_all(move |everyone| {
                    if everyone.state(&of)? != Stands::Served {
                        return Ok(Err(Refused::Nothing));
                    }
                    if everyone.acts(&session)?.is_none_or(|acts| *acts.account != *of) {
                        return Ok(Err(Refused::NotValid));
                    }
                    Ok(File::find(everyone, &of, &id)?.filter(File::is_in_chat).ok_or(Refused::Nothing))
                });
                Ok((account, look.await??))
            }
            Sealed::OfTile { id, shown } => {
                let page = self.sight.page(&shown).await?.ok_or(Refused::Nothing)?;
                // One that was replaced under its key has another id.
                let file = self.kept.find(&page.account, &id).await?.filter(|file| file.tile.as_ref().is_some_and(|(tile, _)| *tile == *page.name));
                Ok((page.account, file.ok_or(Refused::Nothing)?))
            }
        }
    }
}

async fn file(State(given): State<Arc<Given>>, client: Client, uri: Uri, asked: HeaderMap) -> Response {
    let mut answer = given.serve(client, &uri, &asked).await;
    if matches!(answer, Err(Refused::NotValid | Refused::Nothing | Refused::NotSo(_))) && given.refused.take(client, given.kit.clock.now()).is_err() {
        answer = Err(Refused::TooOften);
    }
    let refused = |status, says| (status, file_headers("default-src 'none'; frame-ancestors 'none'; sandbox"), [(header::CACHE_CONTROL, "no-store")], says).into_response();
    match answer {
        Ok(served) => {
            given.answers.served.up();
            served
        }
        Err(Refused::NotValid) => {
            given.answers.not_valid.up();
            refused(StatusCode::FORBIDDEN, "This file address is not valid or has expired.")
        }
        Err(Refused::NotSo(says)) => {
            given.answers.not_valid.up();
            refused(StatusCode::FORBIDDEN, says)
        }
        Err(Refused::Nothing) => {
            given.answers.not_found.up();
            refused(StatusCode::NOT_FOUND, "File not found.")
        }
        Err(Refused::TooOften) => {
            given.answers.too_many.up();
            ([(header::RETRY_AFTER, "60")], refused(StatusCode::TOO_MANY_REQUESTS, TOO_OFTEN)).into_response()
        }
        Err(Refused::Broke(refusal)) => refusal.into_response(),
    }
}

pub(super) fn headers(file: &File) -> HeaderMap {
    let mut headers = if file.is_picture {
        // An address has one picture for good, so a tile that shows it again costs nothing.
        let mut headers = file_headers("default-src 'none'; sandbox");
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable"));
        headers
    } else {
        let mut headers = file_headers("default-src 'none'; frame-ancestors 'none'; sandbox");
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(header::CONTENT_DISPOSITION, HeaderValue::try_from(name::to_save(&file.name)).unwrap_or(HeaderValue::from_static("attachment")));
        headers
    };
    headers.insert(header::CONTENT_TYPE, HeaderValue::try_from(&file.mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    headers
}
