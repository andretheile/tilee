//! The hub's two ports, and the names it answers under at each.

use std::io;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use tilee_kit::clients::{Client, PastProxies};
use tilee_kit::numbers::{Count, Numbers};
use tilee_kit::settings::{Env, Origin, Settings, Wrong};
use tilee_kit::{Kit, Log};
use tokio::net::{TcpListener, UnixListener};
use tokio::time::{sleep, timeout};
use tokio_util::task::TaskTracker;
use tower_service::Service as _;

use crate::address::Proxies;
use crate::apart::refused;
use crate::connection::{self, Connection, Stopping};

const LOOPBACK: &str = "127.0.0.1";
/// How long the headers of a request may take to come in.
const HEADERS: Duration = Duration::from_secs(30);
/// How long to wait when the system gives no connection (too many open files).
const NO_CONNECTION: Duration = Duration::from_millis(200);
/// How long the requests under way may still take once the server stops.
const LAST_REQUESTS: Duration = Duration::from_secs(1);

/// Where the hub answers: on one port with the page and all it asks for, and on another one with the tiles, so that a
/// browser never takes a tile for a part of the page.
///
/// A request under a name that is not the hub's own is refused. Without that, a page elsewhere could have its name lead
/// here and then read, in the browser of somebody who has a hub on their own computer, what this hub answers.
#[derive(Clone, Debug)]
pub struct Ports {
    host: String,
    page: Port,
    tiles: Port,
    proxies: Proxies,
    /// Other names of the page's port, under which workspaces reach it.
    more_names: Vec<String>,
}

#[derive(Clone, Debug)]
struct Port {
    number: u16,
    origin: Origin,
}

impl Ports {
    pub fn read(env: &Env, settings: &Settings) -> Result<Self, Wrong> {
        let more_names = env.list("ALLOWED_HOSTS").map(|name| {
            let host = name.to_ascii_lowercase();
            let wrong = || Wrong(format!("ALLOWED_HOSTS entries are host names with an optional port, such as hub:4400; got \"{name}\""));
            if is_host(&host) { Ok(host) } else { Err(wrong()) }
        });
        Ok(Self {
            host: env.get("HOST").unwrap_or(LOOPBACK).trim_start_matches('[').trim_end_matches(']').to_owned(),
            page: Port { number: env.port("PORT", 4400)?, origin: settings.origin.clone() },
            tiles: Port { number: env.port("WIDGET_PORT", 4401)?, origin: settings.tiles.clone() },
            proxies: Proxies::read(env)?,
            more_names: more_names.collect::<Result<_, _>>()?,
        })
    }

    /// The numbers of both.
    #[must_use]
    pub fn numbers(&self) -> [u16; 2] {
        [self.page.number, self.tiles.number]
    }

    /// What the operator set of it, for the lines that the hub begins with.
    #[must_use]
    pub fn settings(&self) -> Vec<(&'static str, String)> {
        let mut settings = Vec::new();
        if self.host != LOOPBACK {
            settings.push(("Bound to", self.host.clone()));
        }
        if !self.more_names.is_empty() {
            settings.push(("Also host", self.more_names.join(", ")));
        }
        settings.extend(self.proxies.settings());
        settings
    }

    /// Takes both ports. Who connects from now on waits until the hub answers.
    pub async fn listen(self) -> io::Result<Listening> {
        let page = self.take(&self.page).await?;
        let tiles = self.take(&self.tiles).await?;
        Ok(Listening { ports: self, page, tiles })
    }

    async fn take(&self, port: &Port) -> io::Result<TcpListener> {
        let taken = TcpListener::bind((self.host.as_str(), port.number)).await;
        taken.map_err(|error| io::Error::new(error.kind(), format!("cannot listen on {} port {}: {error}", self.host, port.number)))
    }

    /// The names under which whoever sits at this machine reaches a port.
    fn names_here(&self, port: &Port) -> Vec<String> {
        let number = port.number;
        let mut names = vec![format!("localhost:{number}"), format!("127.0.0.1:{number}")];
        match self.host.as_str() {
            "0.0.0.0" | "::" => {}
            host if host.contains(':') => names.push(format!("[{host}]:{number}")),
            host => names.push(format!("{host}:{number}")),
        }
        names
    }
}

/// `host` or `host:port`, as a request names it.
fn is_host(text: &str) -> bool {
    let (host, port) = match text.rsplit_once(':') {
        Some((host, port)) if !port.contains(']') => (host, Some(port)),
        _ => (text, None),
    };
    let host = match host.strip_prefix('[').and_then(|host| host.strip_suffix(']')) {
        Some(address) => !address.is_empty() && address.bytes().all(|byte| byte.is_ascii_hexdigit() || matches!(byte, b':' | b'.')),
        None => !host.is_empty() && host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-')),
    };
    host && port.is_none_or(|port| (1..=5).contains(&port.len()) && port.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Both ports, taken and not answering yet.
pub struct Listening {
    ports: Ports,
    page: TcpListener,
    tiles: TcpListener,
}

impl Listening {
    /// Answers with `page` on the one port and with `tiles` on the other. `is_site` says whether a name is one under which
    /// the tiles' port has somebody's site.
    pub fn serve(self, kit: &Kit, page: Router, tiles: Router, is_site: impl Fn(&str) -> bool + Send + Sync + 'static) -> Serving {
        let Self { ports, page: page_port, tiles: tiles_port } = self;
        let (page_here, tiles_here) = (ports.names_here(&ports.page), ports.names_here(&ports.tiles));
        let Ports { page: Port { origin, .. }, tiles: Port { origin: tiles_origin, .. }, proxies, more_names, .. } = ports;
        let refused = refused(&origin);
        let is_more = Box::new(move |name: &str| more_names.iter().any(|more| more == name));
        let sites = [
            (page_port, Site { origin, here: page_here, more: is_more, refused: refused.clone(), is_page: true, router: page, answers: Answers::among(&kit.numbers, "shell") }),
            (
                tiles_port,
                Site { origin: tiles_origin, here: tiles_here, more: Box::new(is_site), refused, is_page: false, router: tiles, answers: Answers::among(&kit.numbers, "widget") },
            ),
        ];
        let headers = kit.tuning.wait("body", HEADERS);
        let serving = Serving { stopping: Stopping::default(), connections: TaskTracker::new(), headers, log: kit.log.clone() };
        let proxies = Arc::new(proxies);
        for (port, site) in sites {
            let (site, proxies) = (Arc::new(site), Arc::clone(&proxies));
            serving.accept(Door::Port(port), move |peer, mut request| {
                if let Some(peer) = peer {
                    let client: Client = proxies.client(peer, request.headers());
                    request.extensions_mut().insert(client);
                    if proxies.are_past(peer) {
                        request.extensions_mut().insert(PastProxies);
                    }
                }
                let site = Arc::clone(&site);
                async move { site.answer(request).await }
            });
        }
        serving
    }
}

/// The server at work. Dropping it stops nothing.
#[derive(Clone)]
pub struct Serving {
    stopping: Stopping,
    connections: TaskTracker,
    headers: Duration,
    log: Log,
}

impl Serving {
    /// Answers with `router` at a further door too, for a program that whoever runs the server set up beside it: a port of
    /// an inner network, or a socket. The names under which it is asked are not looked at, and nobody is a client there.
    pub fn also(&self, door: Door, router: Router) {
        self.accept(door, move |_, request| {
            let mut router = router.clone();
            async move {
                let Ok(answer) = router.call(request).await;
                answer
            }
        });
    }

    /// Takes no more requests, lets those under way end if they do so soon, and ends all connections.
    pub async fn stop(&self) {
        self.stopping.gently.cancel();
        self.connections.close();
        if timeout(LAST_REQUESTS, self.connections.wait()).await.is_err() {
            self.stopping.now.cancel();
            self.connections.wait().await;
        }
    }

    fn accept<F>(&self, door: Door, answer: impl Fn(Option<IpAddr>, Request<Body>) -> F + Clone + Send + Sync + 'static)
    where
        F: Future<Output = Response> + Send + 'static,
    {
        let serving = self.clone();
        self.connections.spawn(async move {
            loop {
                let accepted = tokio::select! {
                    accepted = door.next() => accepted,
                    () = serving.stopping.gently.cancelled() => return,
                };
                match accepted {
                    Ok((connection, peer)) => {
                        let (answer, stopping, headers) = (answer.clone(), serving.stopping.clone(), serving.headers);
                        serving.connections.spawn(async move { connection::serve(connection, headers, stopping, |request| answer(peer, request)).await });
                    }
                    // One caller's connection that broke before it was taken says nothing about the next.
                    Err(error) if matches!(error.kind(), io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset) => {}
                    Err(error) => {
                        serving.log.seldom("connection.refused", &[("error", &error)]);
                        sleep(NO_CONNECTION).await;
                    }
                }
            }
        });
    }
}

/// Where connections come in.
pub enum Door {
    Port(TcpListener),
    /// A socket on this machine, where who connects has no address.
    Socket(UnixListener),
}

impl Door {
    async fn next(&self) -> io::Result<(Connection, Option<IpAddr>)> {
        Ok(match self {
            Self::Port(port) => {
                let (connection, peer) = port.accept().await?;
                (Connection::Left(connection), Some(peer.ip()))
            }
            Self::Socket(socket) => (Connection::Right(socket.accept().await?.0), None),
        })
    }
}

struct Site {
    /// Where browsers find it.
    origin: Origin,
    here: Vec<String>,
    more: Box<dyn Fn(&str) -> bool + Send + Sync>,
    /// The headers for whoever asks under another name.
    refused: HeaderMap,
    is_page: bool,
    router: Router,
    answers: Answers,
}

/// How many answers a site gave.
struct Answers {
    /// By the hundreds of their status.
    of: [(u16, Count); 5],
    /// Because somebody asked too often, or for too much at once.
    refused: Count,
}

impl Answers {
    fn among(numbers: &Numbers, site: &'static str) -> Self {
        let numbers = numbers.of("origin", site);
        let of = [(1, "1xx"), (2, "2xx"), (3, "3xx"), (4, "4xx"), (5, "5xx")];
        Self {
            of: of.map(|(hundreds, class)| {
                (hundreds, numbers.of("status_class", class).count("tilee_http_requests_total", "Answers, by the address they were asked at and their status."))
            }),
            refused: numbers.count("tilee_rate_limit_refusals_total", "Answers 429, where a limit refused a request, by the address it was asked at."),
        }
    }

    fn gave(&self, status: StatusCode) {
        if let Some((_, count)) = self.of.iter().find(|(hundreds, _)| status.as_u16() / 100 == *hundreds) {
            count.up();
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            self.refused.up();
        }
    }
}

impl Site {
    async fn answer(&self, request: Request<Body>) -> Response {
        let answer = match self.is_asked(&request) {
            Ok(()) => {
                let Ok(answer) = self.router.clone().call(request).await;
                answer
            }
            Err(elsewhere) => elsewhere,
        };
        self.answers.gave(answer.status());
        answer
    }

    /// Whether a request is for this site by its name, or what is said otherwise.
    fn is_asked(&self, request: &Request<Body>) -> Result<(), Response> {
        let mut names = request.headers().get_all(header::HOST).iter();
        let name = names.next().and_then(|name| name.to_str().ok()).filter(|_| names.next().is_none()).unwrap_or_default().to_ascii_lowercase();
        if name == self.origin.host() || (self.more)(&name) {
            return Ok(());
        }
        if !self.here.contains(&name) {
            return Err((StatusCode::MISDIRECTED_REQUEST, self.refused.clone(), format!("Unknown host \"{name}\"")).into_response());
        }
        // The page is only whole at its own address, as only there it may frame tiles.
        let path = request.uri().path();
        if !self.is_page || path == "/api" || path.starts_with("/api/") {
            return Ok(());
        }
        let place = request.uri().path_and_query().map_or("/", |place| place.as_str());
        Err((StatusCode::TEMPORARY_REDIRECT, [(header::LOCATION, format!("{}{place}", self.origin))]).into_response())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ports(more: &[(&str, &str)]) -> Result<Ports, String> {
        let env = [("PUBLIC_ORIGIN", "https://tilee.example"), ("WIDGET_ORIGIN", "https://tiles.example")].iter().chain(more).copied().collect();
        Ports::read(&env, &Settings::read(&env).unwrap()).map_err(|Wrong(why)| why)
    }

    #[test]
    fn a_port_has_the_names_of_this_machine() {
        let names = |host| {
            let ports = ports(&[("HOST", host), ("PORT", "80")]).unwrap();
            ports.names_here(&ports.page)
        };
        assert_eq!(names(""), ["localhost:80", "127.0.0.1:80", "127.0.0.1:80"]);
        assert_eq!(names("0.0.0.0"), ["localhost:80", "127.0.0.1:80"]);
        assert_eq!(names("192.0.2.1").last().unwrap(), "192.0.2.1:80");
        assert_eq!((names("::1").last().unwrap(), names("[::1]").last().unwrap()), (&"[::1]:80".to_owned(), &"[::1]:80".to_owned()));
    }

    #[test]
    fn other_names_are_hosts() {
        assert_eq!(ports(&[("ALLOWED_HOSTS", "Hub:4400, hub.internal,,[::1]:80,[::1]")]).unwrap().more_names, ["hub:4400", "hub.internal", "[::1]:80", "[::1]"]);
        for wrong in ["http://hub", "hub:", "hub:123456", "hub/x", "[hub]", ":80", "ann@hub"] {
            let why = ports(&[("ALLOWED_HOSTS", wrong)]).unwrap_err();
            assert_eq!(why, format!("ALLOWED_HOSTS entries are host names with an optional port, such as hub:4400; got \"{wrong}\""));
        }
    }
}
