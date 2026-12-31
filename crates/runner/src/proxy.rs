//! The way out of the programs that reach only what their person agreed to: a project's, and what a tile's actions run.
//!
//! The packet filter of the workspace lets the user of each reach one port of this machine alone, which is that user's own
//! one here. So whatever the code does, it comes only this way, and gets only a connection to a host that is open to it
//! now, at a public address, for HTTPS. While the runner itself has a step of a project done, such as a build, only that
//! step's hosts are open, for at most so many bytes, and an action's are only while it runs.

use std::collections::BTreeMap;
use std::convert::Infallible;
use std::fmt;
use std::io;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tilee_log::Log;
use tilee_net::{Net, NotOpened};
use tilee_rules::projects::Host;
use tilee_rules::text::first;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::tcp::{ReadHalf, WriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep, sleep_until, timeout};

use crate::users::{Seat, Slot};

/// The port of a project's slot is as many above this one as its number, and that of an action's seat as many above the
/// other. The packet filter names them too (`tilee_workspace::start`).
const PROJECTS: u16 = 4600;
const ACTIONS: u16 = 4610;
/// So many connections of one user are there at once. One more is closed.
const AT_ONCE: usize = 64;
/// So many of them look for their host at once. The others wait for that.
const LOOKING: usize = 8;
const A_MINUTE: f64 = 240.0;
/// So many new ones may come together: the build of an environment opens many.
const TOGETHER: f64 = 60.0;
const HEAD: usize = 8 * 1024;
const ASKING: Duration = Duration::from_secs(10);
const CONNECTING: Duration = Duration::from_secs(30);
/// A connection on which nothing goes either way ends after this time.
const IDLE: Duration = Duration::from_secs(120);

/// Whose programs go this way.
#[derive(Clone, Copy, Debug)]
pub enum Whose {
    Project(Slot),
    Tile(Seat),
}

/// What the programs of one user reach now. A copy of it is the same one.
#[derive(Clone, Default)]
pub struct Gate(Arc<Mutex<Open>>);

#[derive(Default)]
struct Open {
    /// What the person agreed to.
    agreed: Vec<Host>,
    /// While a step of the runner goes, what it reaches, and nothing else is.
    step: Option<Through>,
}

/// Which hosts are open, and for how much.
#[derive(Clone, Default)]
struct Through {
    hosts: Vec<Host>,
    left: Option<Arc<AtomicU64>>,
}

impl Gate {
    pub fn agree_to(&self, hosts: &[Host]) {
        self.open().agreed = hosts.to_vec();
    }

    /// Opens these alone, for at most so many bytes.
    pub fn only(&self, hosts: Vec<Host>, bytes: u64) {
        self.open().step = Some(Through { hosts, left: Some(Arc::new(bytes.into())) });
    }

    /// Opens again what the person agreed to.
    pub fn as_agreed(&self) {
        self.open().step = None;
    }

    fn now(&self) -> Through {
        let open = self.open();
        open.step.clone().unwrap_or_else(|| Through { hosts: open.agreed.clone(), left: None })
    }

    fn open(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Through {
    /// Whether so many bytes more may go.
    fn takes(&self, bytes: usize) -> bool {
        self.left.as_ref().is_none_or(|left| left.fetch_update(Relaxed, Relaxed, |left| left.checked_sub(bytes as u64)).is_ok())
    }

    fn is_used_up(&self) -> bool {
        self.left.as_ref().is_some_and(|left| left.load(Relaxed) == 0)
    }
}

impl Whose {
    /// Where its programs find it.
    pub fn address(self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }

    const fn port(self) -> u16 {
        match self {
            Self::Project(slot) => PROJECTS + slot.number() as u16,
            Self::Tile(seat) => ACTIONS + seat.number() as u16,
        }
    }

    /// What tells its programs of it, whatever language they are in. `authority`: a test's, which signed what stands in for
    /// the hosts out there.
    pub fn variables(self, authority: Option<&str>) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        for name in ["HTTPS_PROXY", "HTTP_PROXY"] {
            env.extend([name.to_owned(), name.to_ascii_lowercase()].map(|name| (name, self.address())));
        }
        env.extend(["NO_PROXY", "no_proxy"].map(|name| (name.to_owned(), String::new())));
        env.insert("NODE_USE_ENV_PROXY".to_owned(), "1".to_owned());
        if let Some(authority) = authority {
            env.extend(["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE"].map(|name| (name.to_owned(), authority.to_owned())));
        }
        env
    }
}

impl fmt::Display for Whose {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if matches!(self, Self::Project(_)) { "project" } else { "tile" })
    }
}

/// The proxy of one user.
#[derive(Clone)]
pub struct Proxy {
    whose: Whose,
    gate: Gate,
    net: Net,
    log: Log,
    looking: Arc<Semaphore>,
    /// How many new connections there may be now, and since when.
    new: Arc<Mutex<(f64, Instant)>>,
}

/// Why somebody gets no connection.
struct No {
    status: &'static str,
    why: String,
    /// What the log says of it, when it is worth a line there.
    logged: Option<&'static str>,
}

fn no(status: &'static str, why: impl Into<String>) -> No {
    No { status, why: why.into(), logged: None }
}

const FORBIDDEN: &str = "403 Forbidden";
const BAD_GATEWAY: &str = "502 Bad Gateway";

impl Proxy {
    pub fn new(whose: Whose, gate: Gate, net: Net, log: Log) -> Self {
        Self { whose, gate, net, log, looking: Arc::new(Semaphore::new(LOOKING)), new: Arc::new(Mutex::new((TOGETHER, Instant::now()))) }
    }

    /// Serves its programs for as long as this is held.
    pub async fn keep(self) -> Infallible {
        match TcpListener::bind(("127.0.0.1", self.whose.port())).await {
            Ok(listener) => self.serve(listener).await,
            Err(error) => {
                self.log.error("proxy.failed", &[("of", &self.whose), ("port", &self.whose.port()), ("error", &error), ("effect", &"it reaches no host")]);
                std::future::pending().await
            }
        }
    }

    async fn serve(self, listener: TcpListener) -> Infallible {
        let places = Arc::new(Semaphore::new(AT_ONCE));
        let mut going = JoinSet::new();
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                // There are no more files to be had just now.
                sleep(Duration::from_millis(100)).await;
                continue;
            };
            while going.try_join_next().is_some() {}
            let Ok(place) = Arc::clone(&places).try_acquire_owned() else { continue };
            let this = self.clone();
            going.spawn(async move {
                this.answer(stream).await;
                drop(place);
            });
        }
    }

    async fn answer(&self, mut client: TcpStream) {
        let Ok(Some((head, sent))) = timeout(ASKING, head_of(&mut client)).await else { return };
        let through = self.gate.now();
        let wanted = wanted(&head);
        let connected = match &wanted {
            Ok(host) => self.connect(host, &through).await,
            Err(status) => Err(no(status, if *status == FORBIDDEN { "only port 443" } else { "The hosts are reached over https only, through CONNECT." })),
        };
        match connected {
            Ok(mut server) => {
                if client.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await.is_ok() && through.takes(sent.len()) && server.write_all(&sent).await.is_ok() {
                    pass_on(&mut client, &mut server, &through).await;
                }
            }
            Err(No { status, why, logged }) => {
                if let (Some(reason), Ok(host)) = (logged, &wanted) {
                    self.log.info("proxy.refused", &[("of", &self.whose), ("port", &self.whose.port()), ("host", &first(host, 100)), ("reason", &reason)]);
                }
                let _ = client.write_all(format!("HTTP/1.1 {status}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n{why}\n").as_bytes()).await;
            }
        }
    }

    async fn connect(&self, host: &str, through: &Through) -> Result<TcpStream, No> {
        if !self.is_soon_enough() {
            return Err(No { logged: Some("too many connections a minute"), ..no("429 Too Many Requests", format!("at most {A_MINUTE} connections a minute")) });
        }
        if !through.hosts.iter().any(|open| open.is_for(host)) {
            return Err(No { logged: Some("not on its list"), ..no(FORBIDDEN, format!("{host} is not on this {}'s list of hosts", self.whose)) });
        }
        if through.is_used_up() {
            return Err(no(FORBIDDEN, "this step has moved as much as it may"));
        }
        let opened = timeout(CONNECTING, async {
            let _looks = self.looking.acquire().await;
            self.net.open(host, 443).await
        });
        opened.await.unwrap_or(Err(NotOpened::Unreachable)).map_err(|why| match why {
            NotOpened::NotPublic => No { logged: Some("not a public address"), ..no(FORBIDDEN, format!("{host} is not at a public address")) },
            NotOpened::Unknown => no(BAD_GATEWAY, format!("{host} could not be looked up")),
            NotOpened::Unreachable => no(BAD_GATEWAY, format!("{host} could not be reached")),
        })
    }

    /// Counts one new connection, if there may be one now.
    fn is_soon_enough(&self) -> bool {
        let mut new = self.new.lock().unwrap_or_else(PoisonError::into_inner);
        let (left, since) = *new;
        let left = (left + since.elapsed().as_secs_f64() * A_MINUTE / 60.0).min(TOGETHER);
        let is_one = left >= 1.0;
        *new = (if is_one { left - 1.0 } else { left }, Instant::now());
        is_one
    }
}

/// The head of a request, and what came behind it already.
async fn head_of(client: &mut TcpStream) -> Option<(Vec<u8>, Vec<u8>)> {
    let mut head = Vec::new();
    while head.len() < HEAD {
        if client.read_buf(&mut head).await.ok()? == 0 {
            return None;
        }
        if let Some(end) = head.windows(4).position(|end| end == b"\r\n\r\n") {
            let behind = head.split_off(end + 4);
            return Some((head, behind));
        }
    }
    None
}

/// The host that is asked for, in small letters, or the status for a request that is not for one.
fn wanted(head: &[u8]) -> Result<String, &'static str> {
    let line = head.split(|byte| *byte == b'\r').next().and_then(|line| std::str::from_utf8(line).ok()).unwrap_or_default();
    let mut words = line.split(' ');
    if words.next() != Some("CONNECT") {
        return Err("405 Method Not Allowed");
    }
    let host = words.next().and_then(|target| target.strip_suffix(":443")).map(|host| host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase());
    host.filter(|host| host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))).ok_or(FORBIDDEN)
}

/// Passes on what both say, until both have ended, one is gone, nothing goes any more, or as much went as may.
async fn pass_on(client: &mut TcpStream, server: &mut TcpStream, through: &Through) {
    let last = Mutex::new(Instant::now());
    let last = || last.lock().unwrap_or_else(PoisonError::into_inner);
    let ((asks, hears), (answers, takes)) = (client.split(), server.split());
    let is_idle = async {
        loop {
            let ends = *last() + IDLE;
            if ends <= Instant::now() {
                return;
            }
            sleep_until(ends).await;
        }
    };
    let moves = || *last() = Instant::now();
    tokio::select! {
        _ = async { tokio::try_join!(one_way(asks, takes, through, moves), one_way(answers, hears, through, moves)) } => {}
        () = is_idle => {}
    }
}

async fn one_way(mut from: ReadHalf<'_>, mut to: WriteHalf<'_>, through: &Through, moves: impl Fn()) -> io::Result<()> {
    let mut piece = vec![0; 16 * 1024];
    loop {
        let got = from.read(&mut piece).await?;
        if got == 0 {
            return to.shutdown().await;
        }
        if !through.takes(got) {
            return Err(io::ErrorKind::QuotaExceeded.into());
        }
        to.write_all(&piece[..got]).await?;
        moves();
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::net::SocketAddr;

    use tilee_net::{Lookup, Parts};

    use super::*;

    fn hosts(names: &[&str]) -> Vec<Host> {
        names.iter().map(|name| Host::try_from(*name).unwrap()).collect()
    }

    /// A proxy, and a server behind it that says back what it hears, at every name but `inside.example.com`.
    async fn stand() -> (Gate, SocketAddr) {
        let echo = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let public: SocketAddr = "93.184.216.34:443".parse().unwrap();
        let stands = HashMap::from([(public, echo.local_addr().unwrap())]);
        let lookup = Lookup::new(move |host, port| async move {
            Ok(match &*host {
                "inside.example.com" => vec![public, SocketAddr::new([10, 0, 0, 1].into(), port)],
                "nowhere.example.com" => vec![],
                _ => vec![public],
            })
        });
        let net = Net::new(Parts { lookup, stands, ..Parts::default() }).unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = echo.accept().await {
                tokio::spawn(async move {
                    let (mut from, mut to) = stream.split();
                    let _ = tokio::io::copy(&mut from, &mut to).await;
                });
            }
        });
        let (gate, listener) = (Gate::default(), TcpListener::bind("127.0.0.1:0").await.unwrap());
        let at = listener.local_addr().unwrap();
        tokio::spawn(Proxy::new(Whose::Project(Slot::all().next().unwrap()), gate.clone(), net, Log::new(Box::new(drop))).serve(listener));
        (gate, at)
    }

    /// What comes back for a request, until the proxy closes the connection.
    async fn asks(at: SocketAddr, request: &str) -> String {
        let mut stream = TcpStream::connect(at).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        stream.shutdown().await.unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer).await;
        answer
    }

    fn connect(target: &str) -> String {
        format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n")
    }

    #[tokio::test]
    async fn only_what_is_agreed_to_is_reached_and_only_where_it_is_public() {
        let (gate, at) = stand().await;
        let says = async |target: &str| asks(at, &(connect(target) + "hello")).await;
        assert_eq!(
            says("api.example.com:443").await,
            "HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\napi.example.com is not on this project's list of hosts\n"
        );
        gate.agree_to(&hosts(&["api.example.com", "*.example.org", "inside.example.com", "nowhere.example.com"]));
        for reached in ["api.example.com:443", "API.example.com.:443", "example.org:443", "a.b.example.org:443"] {
            assert_eq!(says(reached).await, "HTTP/1.1 200 Connection established\r\n\r\nhello", "{reached}");
        }
        for (refused, why) in [
            ("badexample.org:443", "is not on this project's list"),
            ("api.example.com:80", "only port 443"),
            ("api.example.com", "only port 443"),
            ("[::1]:443", "only port 443"),
            ("inside.example.com:443", "inside.example.com is not at a public address"),
            ("nowhere.example.com:443", "nowhere.example.com could not be looked up"),
        ] {
            let said = says(refused).await;
            assert!(said.contains(why), "{refused}: {said}");
        }
        let plain = asks(at, "GET http://api.example.com/ HTTP/1.1\r\n\r\n").await;
        assert!(plain.starts_with("HTTP/1.1 405 Method Not Allowed\r\n") && plain.ends_with("over https only, through CONNECT.\n"), "{plain}");
        assert_eq!(asks(at, &"x".repeat(HEAD + 1)).await, "");
    }

    #[tokio::test]
    async fn a_step_reaches_its_own_hosts_and_moves_no_more_than_it_may() {
        let (gate, at) = stand().await;
        gate.agree_to(&hosts(&["api.example.com"]));
        gate.only(hosts(&["index.example.com"]), 100);
        assert!(asks(at, &connect("api.example.com:443")).await.contains("not on this project's list"));
        assert!(asks(at, &(connect("index.example.com:443") + &"x".repeat(40))).await.ends_with(&"x".repeat(40)));
        // Of the 100 bytes 20 are left, for both ways together.
        assert_eq!(asks(at, &(connect("index.example.com:443") + &"y".repeat(20))).await, "HTTP/1.1 200 Connection established\r\n\r\n");
        assert!(asks(at, &connect("index.example.com:443")).await.contains("this step has moved as much as it may"));
        gate.as_agreed();
        assert!(asks(at, &connect("api.example.com:443")).await.contains(" 200 "));
        assert!(asks(at, &connect("index.example.com:443")).await.contains("not on this project's list"));
    }

    #[tokio::test]
    async fn many_come_together_and_then_only_so_many_a_minute() {
        let (_gate, at) = stand().await;
        let mut said = Vec::new();
        for _ in 0..70 {
            said.push(asks(at, &connect("api.example.com:443")).await);
        }
        let many = said.iter().filter(|said| said.contains("429 Too Many Requests") && said.ends_with("at most 240 connections a minute\n")).count();
        assert!((1..=10).contains(&many), "{many}");
    }
}
