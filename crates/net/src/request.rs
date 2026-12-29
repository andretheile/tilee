//! One request and its answer.

use std::time::Duration;

use bytes::{Bytes, BytesMut};
use http_body_util::{BodyExt as _, Full};
use hyper::body::{Body as _, Incoming};
use hyper::client::conn::http1;
use hyper::header::{ACCEPT_ENCODING, CONNECTION, CONTENT_TYPE, HOST, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::task::JoinSet;
use tokio::time::{Instant, timeout_at};
use url::Url;

use crate::connect::{Net, Stream, Unconnected};

/// The most an answer may say before its body begins.
const HEAD_MOST: usize = 16 * 1024;

/// What is asked, and of whom.
#[derive(Clone, Debug)]
pub struct Ask {
    pub method: Method,
    pub url: Url,
    pub headers: HeaderMap,
    pub body: Bytes,
}

impl Ask {
    pub fn get(url: Url) -> Self {
        Self { method: Method::GET, url, headers: HeaderMap::new(), body: Bytes::new() }
    }

    pub fn post(url: Url, kind: &'static str, body: impl Into<Bytes>) -> Self {
        let headers = HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static(kind))]);
        Self { method: Method::POST, url, headers, body: body.into() }
    }

    /// With a header whose value stands in the code. One that is made while the program runs goes into
    /// `headers`, where what cannot be in a header is an error.
    pub fn with(mut self, name: HeaderName, value: &'static str) -> Self {
        self.headers.insert(name, HeaderValue::from_static(value));
        self
    }
}

/// Why a request brought nothing.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Failure {
    #[error("{at}: {problem}")]
    Address { at: String, problem: &'static str },
    #[error("{0} is not at a public address")]
    NotPublic(String),
    #[error("{0} could not be looked up")]
    Lookup(String),
    /// No connection came to stand.
    #[error("{host} could not be reached ({why})")]
    Connect { host: String, why: &'static str },
    #[error("{host}: its certificate was not accepted ({why})")]
    Tls { host: String, why: &'static str },
    /// The connection stood, and ended before the answer did.
    #[error("{0} broke off")]
    BrokeOff(String),
    #[error("{0} did not answer as a web server does")]
    NotHttp(String),
    #[error("{host} did not answer within {} seconds", .within.as_secs_f64().round())]
    Timeout { host: String, within: Duration },
    #[error("{path} is larger than {most} bytes")]
    TooLarge { path: String, most: usize },
    #[error("{host} answered {}, a redirect; {stays} where its address says", .status.as_u16())]
    Redirect { host: String, status: StatusCode, stays: &'static str },
    #[error("{host} answered {}", .status.as_u16())]
    Status { host: String, status: StatusCode },
    #[error("{host} sent the file encoded ({encoding})")]
    Encoded { host: String, encoding: String },
}

impl Failure {
    /// The one word that logs and what is kept of a failure have for it.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Address { .. } => "address",
            Self::NotPublic(_) => "not_public",
            Self::Lookup(_) => "lookup",
            Self::Connect { .. } | Self::BrokeOff(_) | Self::NotHttp(_) => "connect",
            Self::Tls { .. } => "tls",
            Self::Timeout { .. } => "timeout",
            Self::TooLarge { .. } => "too_large",
            Self::Redirect { .. } => "redirect",
            Self::Status { .. } => "status",
            Self::Encoded { .. } => "encoding",
        }
    }

    /// Whether the other end may have acted on the request. If not, asking again does nothing twice.
    pub fn may_have_arrived(&self) -> bool {
        !matches!(self, Self::Address { .. } | Self::NotPublic(_) | Self::Lookup(_) | Self::Connect { .. } | Self::Tls { .. })
    }

    fn unconnected(host: String, why: Unconnected) -> Self {
        match why {
            Unconnected::NotPublic => Self::NotPublic(host),
            Unconnected::Lookup => Self::Lookup(host),
            Unconnected::Refused(why) => Self::Connect { host, why },
            Unconnected::Tls(why) => Self::Tls { host, why },
        }
    }

    fn after_connecting(host: &str, error: &hyper::Error) -> Self {
        if error.is_parse() { Self::NotHttp(host.to_owned()) } else { Self::BrokeOff(host.to_owned()) }
    }
}

/// An answer whose head has arrived. Its body comes with [`Answer::piece`] or [`Answer::bytes`], within what
/// is left of the request's time; whoever does not want it drops the answer.
#[derive(Debug)]
pub struct Answer {
    pub status: StatusCode,
    pub headers: HeaderMap,
    host: String,
    /// The end of the path, for what is said of a body that is too large.
    path: String,
    within: Duration,
    until: Instant,
    body: Incoming,
    /// Drives the connection, and ends it when the answer is dropped.
    _connection: JoinSet<()>,
}

impl Answer {
    /// A header's value, unless it has bytes that no text has.
    pub fn header(&self, name: HeaderName) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    /// The host that gave it, for what is said of it.
    pub fn host(&self) -> &str {
        &self.host
    }

    /// The next piece of the body, or `None` once it is complete.
    pub async fn piece(&mut self) -> Result<Option<Bytes>, Failure> {
        loop {
            let frame = timeout_at(self.until, self.body.frame()).await.map_err(|_| Failure::Timeout { host: self.host.clone(), within: self.within })?;
            match frame {
                None => return Ok(None),
                Some(Err(error)) => return Err(Failure::after_connecting(&self.host, &error)),
                Some(Ok(frame)) => {
                    // What is no data is the trailers, which nobody asked for.
                    if let Ok(data) = frame.into_data() {
                        return Ok(Some(data));
                    }
                }
            }
        }
    }

    /// The whole body, of `most` bytes at most. One more ends the request.
    pub async fn bytes(mut self, most: usize) -> Result<Bytes, Failure> {
        let too_large = |path: &str| Failure::TooLarge { path: path.to_owned(), most };
        // The length an answer declares, or none when it comes in chunks.
        if self.body.size_hint().lower() > most as u64 {
            return Err(too_large(&self.path));
        }
        let mut all = BytesMut::new();
        while let Some(piece) = self.piece().await? {
            if all.len() + piece.len() > most {
                return Err(too_large(&self.path));
            }
            all.extend_from_slice(&piece);
        }
        Ok(all.freeze())
    }
}

impl Net {
    /// Asks at an address that somebody else chose or could have changed: HTTPS alone, and only a host whose
    /// addresses are all public. Answers once the head of the answer is there.
    pub async fn ask(&self, ask: Ask, within: Duration) -> Result<Answer, Failure> {
        self.send(ask, within, true).await
    }

    /// Asks at an address that the operator set, by HTTP too, wherever it is.
    pub async fn ask_configured(&self, ask: Ask, within: Duration) -> Result<Answer, Failure> {
        self.send(ask, within, false).await
    }

    async fn send(&self, ask: Ask, within: Duration, guarded: bool) -> Result<Answer, Failure> {
        let until = Instant::now() + within;
        let host = ask.url.host_str().unwrap_or_default().to_owned();
        timeout_at(until, self.exchange(ask, &host, within, until, guarded)).await.unwrap_or(Err(Failure::Timeout { host, within }))
    }

    async fn exchange(&self, ask: Ask, host: &str, within: Duration, until: Instant, guarded: bool) -> Result<Answer, Failure> {
        let secure = ask.url.scheme() == "https";
        let request = request(ask, guarded)?;
        let unconnected = |why| Failure::unconnected(host.to_owned(), why);
        let stream: Box<dyn Stream> = if secure {
            Box::new(self.connect_securely(host, request.port, guarded).await.map_err(unconnected)?)
        } else {
            Box::new(self.connect(host, request.port, guarded).await.map_err(unconnected)?)
        };

        let broken = |error: hyper::Error| Failure::after_connecting(host, &error);
        let (mut to, connection) = http1::Builder::new().max_buf_size(HEAD_MOST).handshake(TokioIo::new(stream)).await.map_err(broken)?;
        let mut driven = JoinSet::new();
        driven.spawn(async move {
            // How it ends is told where the answer is read.
            let _ = connection.await;
        });
        let (head, body) = to.send_request(request.request).await.map_err(broken)?.into_parts();
        Ok(Answer { status: head.status, headers: head.headers, host: host.to_owned(), path: request.path, within, until, body, _connection: driven })
    }
}

struct Prepared {
    request: Request<Full<Bytes>>,
    port: u16,
    path: String,
}

fn request(ask: Ask, guarded: bool) -> Result<Prepared, Failure> {
    let Ask { method, url, mut headers, body } = ask;
    let refused = |problem| Failure::Address { at: url.origin().ascii_serialization(), problem };
    if url.scheme() != "https" && (guarded || url.scheme() != "http") {
        return Err(refused("it must be an https address"));
    }
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else { return Err(refused("it needs a host")) };
    let authority = url.port().map_or_else(|| host.to_owned(), |port| format!("{host}:{port}"));
    headers.insert(HOST, HeaderValue::try_from(authority).map_err(|_| refused("it needs a host"))?);
    headers.insert(CONNECTION, HeaderValue::from_static("close"));
    // Nothing is unpacked here, so nothing packed is asked for.
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    let target = url.query().map_or_else(|| url.path().to_owned(), |query| format!("{}?{query}", url.path()));
    let mut request = Request::builder().method(method).uri(target).body(Full::new(body)).map_err(|_| refused("its path cannot be asked for"))?;
    *request.headers_mut() = headers;
    let path = url.path();
    let path = path.char_indices().nth_back(79).map_or(path, |(at, _)| &path[at..]).to_owned();
    Ok(Prepared { request, port, path })
}
