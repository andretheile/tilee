//! The hub, as the runner speaks to it: always the runner asks, and the hub answers. What the hub wants of the
//! workspace comes on one long answer, the [line](Hub::line).

mod line;
mod patience;

use std::sync::Arc;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tilee_net::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderName, HeaderValue, RETRY_AFTER};
use tilee_net::{Answer, Ask, Failure, HeaderMap, Method, Net, StatusCode, Url};
use tokio::sync::watch;

pub use line::{Came, Trigger};
pub use patience::Patience;
pub use tilee_rules::triggers::Id;

/// How long a request and its answer may take together.
const WITHIN: Duration = Duration::from_secs(60);
/// And so much longer for this many bytes, on the slowest line that a workspace is taken to have.
const BYTES_PER_SECOND: usize = 64 * 1024;
/// More than any answer of the hub's has.
const MOST: usize = 64 << 20;
/// So much is read of an answer that says no.
const MOST_OF_A_NO: usize = 64 * 1024;

/// Why the hub did not do something.
#[derive(Debug, thiserror::Error)]
pub enum HubFailure {
    #[error("{asked}: {why}")]
    Away { asked: String, why: Failure },
    #[error("{asked} answered {}{}{}", .status.as_u16(), after(" ", .code), after(": ", .said))]
    Refused {
        asked: String,
        status: StatusCode,
        /// The hub's own word for why, or nothing.
        code: String,
        said: String,
        /// How long the hub wants to be left alone.
        wait: Option<Duration>,
    },
    #[error("{asked} answered what the runner cannot read ({why})")]
    Unreadable { asked: String, why: String },
}

impl HubFailure {
    /// Whether the same request may work later: the hub is away or busy, does not take the workspace just now, or waits for
    /// it to take over a board.
    pub fn may_pass(&self) -> bool {
        match self {
            Self::Away { .. } | Self::Unreadable { .. } => true,
            Self::Refused { status, code, .. } => {
                let is_busy = matches!(*status, StatusCode::TOO_MANY_REQUESTS | StatusCode::REQUEST_TIMEOUT | StatusCode::UNAUTHORIZED);
                status.is_server_error() || is_busy || code.starts_with("handover_")
            }
        }
    }

    /// Whether the hub said no with this word.
    pub fn is(&self, word: &str) -> bool {
        matches!(self, Self::Refused { code, .. } if code == word)
    }

    /// Whether the hub has nothing at that path, or nothing any more.
    pub fn is_missing(&self) -> bool {
        matches!(self, Self::Refused { status, .. } if matches!(*status, StatusCode::NOT_FOUND | StatusCode::GONE))
    }

    fn wait(&self) -> Option<Duration> {
        if let Self::Refused { wait, .. } = self { *wait } else { None }
    }
}

/// `text` with what parts it from what stands before, or nothing.
fn after(part: &str, text: &str) -> String {
    if text.is_empty() { String::new() } else { format!("{part}{text}") }
}

/// An answer of the hub's, for whoever asked through the runner.
#[derive(Clone, Debug)]
pub struct Passed {
    pub status: StatusCode,
    pub content_type: Option<HeaderValue>,
    pub body: Vec<u8>,
}

impl Passed {
    /// The word with which the hub refused it, if it did; empty when it said none.
    pub fn refused_with(&self) -> Option<String> {
        let word = || Some(serde_json::from_slice::<serde_json::Value>(&self.body).ok()?["error"]["code"].as_str()?.to_owned());
        (!self.status.is_success()).then(|| word().unwrap_or_default())
    }
}

/// The way to the hub. A copy of it is the same one.
#[derive(Clone)]
pub struct Hub(Arc<Inner>);

struct Inner {
    net: Net,
    /// Its address, without a slash at its end.
    at: String,
    token: HeaderValue,
    standing: watch::Sender<Standing>,
}

/// How the hub takes the workspace.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    /// It was not asked yet, or is away.
    Unknown,
    /// It has the workspace on its line.
    OnLine,
    /// It does not take the workspace's token: that has ended, or its account is suspended.
    Refused,
}

/// The workspace's token cannot stand in a header.
#[derive(Debug, thiserror::Error)]
#[error("the workspace token has characters that no token has")]
pub struct NoToken;

impl Hub {
    pub fn new(net: Net, at: String, token: &str) -> Result<Self, NoToken> {
        let mut token = HeaderValue::try_from(format!("Bearer {token}")).map_err(|_| NoToken)?;
        token.set_sensitive(true);
        Ok(Self(Arc::new(Inner { net, at, token, standing: watch::Sender::new(Standing::Unknown) })))
    }

    /// Its address, as the workspace reaches it.
    pub fn address(&self) -> &str {
        &self.0.at
    }

    pub fn standing(&self) -> watch::Receiver<Standing> {
        self.0.standing.subscribe()
    }

    /// What the hub has at a path.
    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, HubFailure> {
        let bytes = self.get_bytes(path, MOST).await?;
        serde_json::from_slice(&bytes).map_err(|error| HubFailure::Unreadable { asked: format!("GET {path}"), why: error.to_string() })
    }

    /// The same as it is, of `most` bytes at most.
    pub async fn get_bytes(&self, path: &str, most: usize) -> Result<Vec<u8>, HubFailure> {
        let asked = format!("GET {path}");
        let within = WITHIN + slowest(most.min(MOST));
        let answer = self.send(Method::GET, path, &asked, HeaderMap::new(), Vec::new(), within).await?;
        answer.bytes(most).await.map(Into::into).map_err(|why| HubFailure::Away { asked, why })
    }

    /// Puts something in the place of what the hub had at a path.
    pub async fn put(&self, path: &str, body: &impl Serialize) -> Result<(), HubFailure> {
        self.tell(Method::PUT, path, json(path, body)?, HeaderMap::from_iter([JSON])).await
    }

    /// The same, with what the hub answers.
    pub async fn put_for<T: DeserializeOwned>(&self, path: &str, body: &impl Serialize) -> Result<T, HubFailure> {
        let asked = format!("PUT {path}");
        let body = json(path, body)?;
        let within = WITHIN + slowest(body.len());
        let answer = self.send(Method::PUT, path, &asked, HeaderMap::from_iter([JSON]), body, within).await?;
        let bytes = answer.bytes(MOST).await.map_err(|why| HubFailure::Away { asked: asked.clone(), why })?;
        serde_json::from_slice(&bytes).map_err(|error| HubFailure::Unreadable { asked, why: error.to_string() })
    }

    /// The same, saying that it takes over the board that the hub handed over by this name.
    pub async fn put_taking(&self, path: &str, body: &impl Serialize, handed_over: Option<&str>) -> Result<(), HubFailure> {
        let taking = handed_over.and_then(|id| Some((TAKES, HeaderValue::from_str(id).ok()?)));
        self.tell(Method::PUT, path, json(path, body)?, [JSON].into_iter().chain(taking).collect()).await
    }

    /// The same for something that is no JSON.
    pub async fn put_bytes(&self, path: &str, body: Vec<u8>) -> Result<(), HubFailure> {
        self.tell(Method::PUT, path, body, HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"))])).await
    }

    pub async fn post(&self, path: &str, body: &impl Serialize) -> Result<(), HubFailure> {
        self.tell(Method::POST, path, json(path, body)?, HeaderMap::from_iter([JSON])).await
    }

    pub async fn delete(&self, path: &str) -> Result<(), HubFailure> {
        self.tell(Method::DELETE, path, Vec::new(), HeaderMap::new()).await
    }

    /// Passes a request on for somebody in the workspace, and gives whatever the hub answers. It goes with the workspace's
    /// token, unless it brings another one.
    pub async fn pass_on(&self, method: Method, path: &str, headers: HeaderMap, body: Vec<u8>, within: Duration) -> Result<Passed, HubFailure> {
        let asked = format!("{method} {path}");
        let answer = self.ask(method, path, &asked, headers, body, within).await?;
        let (status, content_type) = (answer.status, answer.header(CONTENT_TYPE).and_then(|value| HeaderValue::from_str(value).ok()));
        let body = answer.bytes(MOST).await.map_err(|why| HubFailure::Away { asked, why })?.into();
        Ok(Passed { status, content_type, body })
    }

    async fn tell(&self, method: Method, path: &str, body: Vec<u8>, headers: HeaderMap) -> Result<(), HubFailure> {
        let (asked, within) = (format!("{method} {path}"), WITHIN + slowest(body.len()));
        self.send(method, path, &asked, headers, body, within).await.map(drop)
    }

    /// One request, answered once the hub says that it did it.
    async fn send(&self, method: Method, path: &str, asked: &str, headers: HeaderMap, body: Vec<u8>, within: Duration) -> Result<Answer, HubFailure> {
        let answer = self.ask(method, path, asked, headers, body, within).await?;
        if answer.status.is_success() { Ok(answer) } else { Err(refused(asked, answer).await) }
    }

    async fn ask(&self, method: Method, path: &str, asked: &str, mut headers: HeaderMap, body: Vec<u8>, within: Duration) -> Result<Answer, HubFailure> {
        let away = |why| HubFailure::Away { asked: asked.to_owned(), why };
        let at = &self.0.at;
        let url = Url::parse(&format!("{at}{path}")).map_err(|_| away(Failure::Address { at: at.clone(), problem: "no address" }))?;
        headers.entry(ACCEPT).or_insert(HeaderValue::from_static("application/json"));
        headers.entry(AUTHORIZATION).or_insert_with(|| self.0.token.clone());
        self.0.net.ask_configured(Ask { method, url, headers, body: body.into() }, within).await.map_err(away)
    }
}

const JSON: (HeaderName, HeaderValue) = (CONTENT_TYPE, HeaderValue::from_static("application/json"));

fn json(path: &str, body: &impl Serialize) -> Result<Vec<u8>, HubFailure> {
    serde_json::to_vec(body).map_err(|error| HubFailure::Unreadable { asked: path.to_owned(), why: error.to_string() })
}

fn slowest(bytes: usize) -> Duration {
    Duration::from_secs((bytes / BYTES_PER_SECOND) as u64)
}

/// What the hub said instead of doing it.
async fn refused(asked: &str, answer: Answer) -> HubFailure {
    #[derive(Deserialize)]
    struct Said {
        error: Why,
    }
    #[derive(Deserialize)]
    struct Why {
        #[serde(default)]
        code: String,
        #[serde(default)]
        message: String,
    }
    let status = answer.status;
    let seconds = answer.header(RETRY_AFTER).and_then(|value| value.trim().parse().ok());
    let wait = seconds.filter(|&seconds: &u32| seconds > 0).map(|seconds| Duration::from_secs(seconds.into()));
    let body = answer.bytes(MOST_OF_A_NO).await.unwrap_or_default();
    let (code, said) = match serde_json::from_slice(&body) {
        Ok(Said { error: Why { code, message } }) => (code, message),
        // Something in front of the hub.
        Err(_) => (String::new(), String::from_utf8_lossy(&body).chars().take(200).collect()),
    };
    HubFailure::Refused { asked: asked.to_owned(), status, code, said, wait }
}

/// `x-board-knows`: what a runner says that it can do.
const KNOWS: HeaderName = HeaderName::from_static("x-board-knows");
/// `x-board-handover`: the board that what is sent was made from.
const TAKES: HeaderName = HeaderName::from_static("x-board-handover");

#[cfg(test)]
pub mod tests {
    use serde_json::{Value, json};
    use tilee_stand_ins::{Asked, Reply, Web};

    use super::*;

    pub async fn hub<F: Future<Output = Reply> + Send + 'static>(answer: impl Fn(Asked) -> F + Send + Sync + 'static) -> (Web, Hub) {
        let web = Web::start(None, answer).await;
        let hub = Hub::new(Net::new(tilee_net::Parts::default()).unwrap(), format!("http://{}", web.address), "bw_1").unwrap();
        (web, hub)
    }

    #[tokio::test]
    async fn the_token_goes_with_every_request() {
        let (web, hub) = hub(async |asked: Asked| Reply::ok(json!({ "was": asked.path }).to_string())).await;
        assert_eq!(hub.get::<Value>("/api/x?y=1").await.unwrap(), json!({ "was": "/api/x?y=1" }));
        hub.put("/api/z", &json!({ "a": 1 })).await.unwrap();
        let asked = web.asked();
        assert_eq!((asked[0].method.as_str(), asked[1].method.as_str(), asked[1].body.as_slice()), ("GET", "PUT", &br#"{"a":1}"#[..]));
        assert!(asked.iter().all(|asked| asked.header("authorization") == Some("Bearer bw_1") && asked.header("accept") == Some("application/json")));
        assert_eq!((asked[0].header("content-type"), asked[1].header("content-type")), (None, Some("application/json")));
        assert!(Hub::new(Net::new(tilee_net::Parts::default()).unwrap(), String::new(), "a\nb").is_err());
    }

    #[tokio::test]
    async fn a_no_says_why_and_whether_it_may_pass() {
        let answer = async |asked: Asked| match &*asked.path {
            "/busy" => Reply::status(429).with("retry-after", "7"),
            "/no" => Reply::Answer { status: 409, headers: Vec::new(), body: json!({ "error": { "code": "job_ended", "message": "It ended." } }).to_string().into() },
            "/proxy" => Reply::Answer { status: 502, headers: vec![("retry-after", "Wed, 21 Oct 2026 07:28:00 GMT".into())], body: "x".repeat(1000).into() },
            _ => Reply::ok("not json"),
        };
        let (web, hub) = hub(answer).await;
        let failure = hub.post("/no", &()).await.unwrap_err();
        assert_eq!((failure.to_string().as_str(), failure.may_pass(), failure.wait()), ("POST /no answered 409 job_ended: It ended.", false, None));
        let failure = hub.post("/busy", &()).await.unwrap_err();
        assert_eq!((failure.may_pass(), failure.wait()), (true, Some(Duration::from_secs(7))));
        let failure = hub.get::<Value>("/proxy").await.unwrap_err();
        assert_eq!((failure.to_string(), failure.may_pass(), failure.wait()), (format!("GET /proxy answered 502: {}", "x".repeat(200)), true, None));
        assert!(matches!(hub.get::<Value>("/other").await, Err(HubFailure::Unreadable { .. })));
        drop(web);
        let failure = hub.get::<Value>("/x").await.unwrap_err();
        assert!(failure.may_pass() && failure.to_string().starts_with("GET /x: 127.0.0.1 "), "{failure}");
    }
}
