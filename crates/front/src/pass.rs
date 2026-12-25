//! Passing a request on to the hub and its answer back, both as they come, so that nothing large waits here.

use std::convert::Infallible;
use std::error::Error;
use std::io;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, Response, StatusCode, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use tilee_log::Log;
use tokio::net::UnixStream;
use tokio::sync::Notify;
use tokio::time::{Instant, sleep};

use crate::documents::Documents;
use crate::files::Files;
use crate::handed::{self, Places};
use crate::link::StreamId;
use crate::streams::Streams;

/// The address a request came from, for the hub. What a caller writes there itself is replaced, and the hub
/// believes it on the front's sockets alone.
const PEER: HeaderName = HeaderName::from_static("tilee-peer");
/// In the hub's answer: the number of the live connection this request opened.
const STREAM: HeaderName = HeaderName::from_static("tilee-stream");
/// In the hub's answer, which then has no body: where the file lies that the caller is given.
const FILE: HeaderName = HeaderName::from_static("tilee-file");
/// Beside it for a file anybody may load: the caller's name, under which its sends are counted.
const FILE_FOR: HeaderName = HeaderName::from_static("tilee-file-for");

/// What belongs to one connection and not to the message (RFC 9110, 7.6.1). `Expect` is answered here.
const OF_THE_CONNECTION: [HeaderName; 9] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    HeaderName::from_static("proxy-connection"),
    header::PROXY_AUTHENTICATE,
    header::TE,
    header::TRAILER,
    header::TRANSFER_ENCODING,
    header::UPGRADE,
    header::EXPECT,
];

/// A connection to the hub that nothing uses is kept this long; the hub itself closes none.
const IDLE: Duration = Duration::from_secs(60);

/// A Unix socket whose queue is full refuses at once, where a port would let the caller wait. So a request
/// asks again this often while the hub is busy, and gives up after `BUSY_MOST`.
const BUSY: Duration = Duration::from_millis(20);
const BUSY_MOST: Duration = Duration::from_secs(30);

/// The hub takes a body up to this size off the connection also when it does not want it.
const SMALL: u64 = 64 * 1024;

pub type AnswerBody = BoxBody<Bytes, Box<dyn Error + Send + Sync>>;

/// The way to one of the hub's two sites.
#[derive(Clone)]
pub struct Hub {
    client: Client<Socket, Incoming>,
    /// For a request with a body that is large or of unknown length, on a connection of its own: the hub may
    /// answer without having read it all, and then ends the connection at a moment when another request could
    /// have begun on it.
    once: Client<Socket, Incoming>,
    streams: Streams,
    /// The files answered here before the hub is asked.
    files: Option<Files>,
    /// Where the hub's answers may be tiles' documents.
    documents: Option<Documents>,
    places: Places,
    log: Log,
}

impl Hub {
    pub fn new(socket: &Path, streams: Streams, files: Option<Files>, documents: Option<Documents>, log: Log) -> Self {
        let mut builder = Client::builder(TokioExecutor::new());
        // The caller's own Host goes on, and a request without one stays without.
        builder.pool_timer(TokioTimer::new()).pool_idle_timeout(IDLE).set_host(false);
        let client = builder.build(Socket::from(socket));
        let once = builder.pool_max_idle_per_host(0).build(Socket::from(socket));
        Self { client, once, streams, files, documents, places: Places::default(), log }
    }

    /// `cut` ends the caller's connection at once.
    pub async fn answer(&self, mut request: Request<Incoming>, peer: SocketAddr, cut: Arc<Notify>) -> Response<AnswerBody> {
        if let Some(files) = &self.files
            && let Some(answer) = files.answer(&request).await
        {
            return answer;
        }
        let path = request.uri().path_and_query().map_or("/", |path| path.as_str());
        let Ok(uri) = Uri::try_from(format!("http://hub{path}")) else {
            return refusal(StatusCode::BAD_REQUEST, "bad_request", "the address of the request is not valid");
        };
        *request.uri_mut() = uri;
        *request.version_mut() = hyper::Version::HTTP_11;
        if request.headers().contains_key(header::TRANSFER_ENCODING) {
            request.headers_mut().remove(header::CONTENT_LENGTH);
        }
        drop_connection_headers(request.headers_mut());
        if let Ok(peer) = HeaderValue::try_from(peer.ip().to_string()) {
            request.headers_mut().insert(PEER, peer);
        }

        let sends = request.method() != Method::HEAD;
        let small = request.body().size_hint().upper().is_some_and(|length| length <= SMALL);
        let client = if small { &self.client } else { &self.once };
        let asked = self.documents.as_ref().map(|documents| (documents, documents.ask(&mut request)));
        let mut response = match client.request(request).await {
            Ok(response) => response,
            Err(error) => {
                let cause = Error::source(&error).map(ToString::to_string).unwrap_or_default();
                self.log.seldom("hub.unanswered", &[("error", &error), ("cause", &cause)]);
                return unanswered();
            }
        };
        drop_connection_headers(response.headers_mut());
        let for_whom = response.headers_mut().remove(FILE_FOR);
        if let Some(file) = response.headers_mut().remove(FILE) {
            return self.hand(file, for_whom.filter(|_| sends), response, cut).await;
        }
        let Some(stream) = response.headers_mut().remove(STREAM) else {
            let response = response.map(|body| body.map_err(Into::into).boxed());
            return match asked {
                Some((documents, asked)) => documents.answer(asked, response).await,
                None => response,
            };
        };
        let live = stream.to_str().ok().and_then(|id| id.parse::<StreamId>().ok()).and_then(|id| self.streams.claim(id, cut));
        let Some(live) = live else {
            return refusal(StatusCode::SERVICE_UNAVAILABLE, "stream_ended", "the live connection ended before it began; try again");
        };
        response.headers_mut().remove(header::CONTENT_LENGTH);
        response.map(|_| live.map_err(never).boxed())
    }

    /// `response` with the file at `place` as its body.
    async fn hand(&self, place: HeaderValue, for_whom: Option<HeaderValue>, mut response: Response<Incoming>, cut: Arc<Notify>) -> Response<AnswerBody> {
        let held = match for_whom.map(|caller| self.places.take(caller, cut)) {
            Some(None) => {
                let mut busy = refusal(StatusCode::SERVICE_UNAVAILABLE, "busy", "too many files are being sent; try again in a moment");
                busy.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
                return instead(response, busy);
            }
            held => held.flatten(),
        };
        match handed::body(&place, held).await {
            Ok((length, body)) => {
                response.headers_mut().insert(header::CONTENT_LENGTH, length.into());
                response.map(|_| body)
            }
            Err(error) => {
                self.log.seldom("file.unread", &[("error", &error)]);
                instead(response, refusal(StatusCode::NOT_FOUND, "file_gone", "the file is not there any more"))
            }
        }
    }
}

/// `refusal` in place of a file's `response`, with what the hub allows a page to do with either.
fn instead(response: Response<Incoming>, mut refusal: Response<AnswerBody>) -> Response<AnswerBody> {
    let mut headers = response.into_parts().0.headers;
    for of_the_file in [header::CONTENT_DISPOSITION, header::CONTENT_LENGTH, header::ETAG] {
        headers.remove(of_the_file);
    }
    headers.extend(std::mem::take(refusal.headers_mut()));
    *refusal.headers_mut() = headers;
    refusal
}

pub fn unanswered() -> Response<AnswerBody> {
    refusal(StatusCode::BAD_GATEWAY, "hub_unavailable", "the server did not answer; try again in a moment")
}

fn drop_connection_headers(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> =
        headers.get_all(header::CONNECTION).iter().filter_map(|value| value.to_str().ok()).flat_map(|value| value.split(',')).filter_map(|name| name.trim().parse().ok()).collect();
    // A caller must not take away what the message needs by naming it there.
    for name in named.iter().filter(|name| **name != header::HOST && **name != header::CONTENT_LENGTH).chain(&OF_THE_CONNECTION) {
        headers.remove(name);
    }
}

/// An error in the form of the hub's own (`apiError` in `hub/src/http.ts`).
fn refusal(status: StatusCode, code: &str, message: &str) -> Response<AnswerBody> {
    let body = serde_json::json!({ "error": { "code": code, "message": message } }).to_string();
    let mut response = Response::new(Full::from(body).map_err(never).boxed());
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub fn whole(status: StatusCode, headers: HeaderMap, body: Bytes) -> Response<AnswerBody> {
    let mut response = Response::new(Full::from(body).map_err(never).boxed());
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

pub fn never(never: Infallible) -> Box<dyn Error + Send + Sync> {
    match never {}
}

/// Connects to a Unix socket, whatever address is asked for.
#[derive(Clone)]
struct Socket(Arc<PathBuf>);

impl From<&Path> for Socket {
    fn from(path: &Path) -> Self {
        Self(Arc::new(path.into()))
    }
}

impl tower_service::Service<Uri> for Socket {
    type Response = TokioIo<UnixStream>;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = io::Result<Self::Response>> + Send>>;

    fn poll_ready(&mut self, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, _: Uri) -> Self::Future {
        let path = self.0.clone();
        Box::pin(async move {
            let until = Instant::now() + BUSY_MOST;
            loop {
                match UnixStream::connect(&*path).await {
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < until => sleep(BUSY).await,
                    connected => return connected.map(TokioIo::new),
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_belongs_to_the_connection_stays_here() {
        let mut headers = HeaderMap::new();
        for (name, value) in
            [("connection", "close, X-Hop, content-length, host"), ("x-hop", "1"), ("te", "trailers"), ("host", "tilee.app"), ("content-length", "3"), ("cookie", "a=b")]
        {
            headers.insert(HeaderName::from_static(name), HeaderValue::from_static(value));
        }
        drop_connection_headers(&mut headers);
        let mut left: Vec<&str> = headers.keys().map(HeaderName::as_str).collect();
        left.sort_unstable();
        assert_eq!(left, ["content-length", "cookie", "host"]);
    }
}
