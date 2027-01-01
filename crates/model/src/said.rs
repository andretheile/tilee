//! An answer of the model on its way to the agent, piece by piece as it comes.
//!
//! Until its first word an answer may take minutes: others have their turn before, and a small machine reads a long
//! conversation slowly. A connection on which nothing comes for that long is ended by proxies and by agents. So after a
//! moment the agent gets an answer without a word in it, with a comment now and then. What goes wrong within that moment is
//! refused with its status; later it is the last event.

use std::any::Any;
use std::mem;
use std::pin::Pin;
use std::time::Duration;

use axum::body::Body;
use axum::http::{HeaderValue, header};
use axum::response::Response;
use bytes::Bytes;
use futures_util::stream::unfold;
use serde_json::json;
use tilee_kit::{Answer, Refusal};
use tilee_net::StatusCode;
use tokio::time::timeout;

use crate::computers::{self, BrokeOff};
use crate::paid::Bill;

/// After so long without a word there is a comment.
pub(crate) const BEAT: Duration = Duration::from_secs(10);
/// It is on a line of its own, which readers of events pass over, also in the middle of an event.
const WAITS: &[u8] = b": waits\n";

/// An answer that has begun, of whatever has the model.
pub(crate) enum Told {
    /// With what it costs, where it is paid.
    Service(tilee_net::Answer, Option<Box<Bill>>),
    Computer(computers::Told),
}

impl Told {
    /// Its status, and whether it is a stream of events.
    pub fn head(&self) -> (StatusCode, bool) {
        match self {
            Self::Service(answer, _) => (answer.status, answer.header(header::CONTENT_TYPE).is_some_and(|kind| kind.starts_with("text/event-stream"))),
            Self::Computer(answer) => (answer.status, answer.is_events),
        }
    }

    pub async fn piece(&mut self) -> Result<Option<Bytes>, BrokeOff> {
        match self {
            Self::Service(answer, bill) => {
                let piece = answer.piece().await.map_err(|_| BrokeOff)?;
                if let (Some(bill), Some(piece)) = (bill, &piece) {
                    bill.hears(piece);
                }
                Ok(piece)
            }
            Self::Computer(answer) => answer.piece().await,
        }
    }

    /// What one says that is no answer, or as much of it as came, up to `most` bytes.
    pub async fn refuses(&mut self, most: usize) -> Vec<u8> {
        if let Self::Service(_, Some(bill)) = self {
            bill.is_free();
        }
        let mut all = Vec::new();
        while all.len() < most
            && let Ok(Some(piece)) = self.piece().await
        {
            all.extend_from_slice(&piece[..piece.len().min(most - all.len())]);
        }
        all
    }
}

/// One that the agent is told.
pub(crate) struct Said {
    pub answer: Told,
    #[expect(dead_code, reason = "it is held, not read: the turn, which ends with the answer")]
    pub held: Box<dyn Any + Send>,
}

pub(crate) type Comes = Pin<Box<dyn Future<Output = Answer<Said>> + Send>>;

enum Stage {
    Waits(Comes),
    /// Whether the last piece ended with its line.
    Says(Said, bool),
    Over,
}

/// Tells an answer once it comes. Whoever leaves gives up the turn, and the program that has the model stops.
pub(crate) async fn told(mut comes: Comes, beat: Duration) -> Answer<Response> {
    let stage = match timeout(beat, &mut comes).await {
        Ok(said) => Stage::Says(said?, true),
        Err(_) => Stage::Waits(comes),
    };
    let pieces = unfold(stage, move |mut stage| async move {
        let piece = stage.next(beat).await?;
        Some((Ok::<_, std::convert::Infallible>(piece), stage))
    });
    let mut response = Response::new(Body::from_stream(pieces));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream; charset=utf-8"));
    // So that a proxy in front passes each piece on at once.
    headers.insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

impl Stage {
    async fn next(&mut self, beat: Duration) -> Option<Bytes> {
        loop {
            match self {
                Self::Over => return None,
                Self::Waits(comes) => match timeout(beat, comes).await {
                    Err(_) => return Some(Bytes::from_static(WAITS)),
                    Ok(Ok(said)) => *self = Self::Says(said, true),
                    Ok(Err(refusal)) => return Some(self.fails(&refusal)),
                },
                Self::Says(said, has_ended_line) => match timeout(beat, said.answer.piece()).await {
                    Err(_) if *has_ended_line => return Some(Bytes::from_static(WAITS)),
                    Err(_) => {}
                    Ok(Ok(Some(piece))) if piece.is_empty() => {}
                    Ok(Ok(Some(piece))) => {
                        *has_ended_line = piece.ends_with(b"\n");
                        return Some(piece);
                    }
                    Ok(Ok(None)) => *self = Self::Over,
                    Ok(Err(_)) => return Some(self.fails(&crate::broke_off())),
                },
            }
        }
    }

    /// The last event says why there is no more.
    fn fails(&mut self, refusal: &Refusal) -> Bytes {
        let begins = if matches!(mem::replace(self, Self::Over), Self::Says(_, false)) { "\n\n" } else { "\n" };
        // By this agents tell what is worth another try.
        let kind = if refusal.status().is_server_error() { "server_error" } else { "invalid_request_error" };
        let error = json!({ "error": { "code": refusal.code(), "message": format!("{refusal:#}"), "type": kind } });
        format!("{begins}data: {error}\n\n").into()
    }
}
