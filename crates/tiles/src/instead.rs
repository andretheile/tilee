//! What somebody gets who does not get what they asked for. They see it in the frame of a tile, so it is for people and
//! not for programs, and says nothing of what there is or is not.

use axum::http::{StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use tilee_kit::Refusal;

#[derive(Debug)]
pub(crate) enum Instead {
    /// The address was not made here, or its time is over.
    NotValid,
    /// There is nothing for the one who asks.
    Nothing,
    /// It is asked for too often, in the words of what it is.
    TooOften(&'static str),
    Broke(Refusal),
}

pub(crate) const TOO_OFTEN: &str = "Too many requests; try again in a minute.";

impl From<Refusal> for Instead {
    fn from(refusal: Refusal) -> Self {
        Self::Broke(refusal)
    }
}

impl IntoResponse for Instead {
    fn into_response(self) -> Response {
        let page = |status, title, says| (status, Html(format!("<!doctype html><meta charset=\"utf-8\"><title>{title}</title><p>{says}</p>"))).into_response();
        match self {
            Self::NotValid => page(StatusCode::FORBIDDEN, "Forbidden", "This widget address is not valid or has expired."),
            Self::Nothing => page(StatusCode::NOT_FOUND, "Not found", "Widget not found."),
            // The window of every limit here is a minute.
            Self::TooOften(says) => (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "60")], says).into_response(),
            Self::Broke(refusal) => refusal.into_response(),
        }
    }
}
