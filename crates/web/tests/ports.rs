//! The two ports, as whoever connects to them meets them.

use std::sync::Arc;
use std::sync::atomic::{AtomicU16, Ordering};
use std::time::Duration;

use axum::extract::Path;
use axum::http::HeaderMap;
use axum::routing::{get, put};
use axum::{Extension, Router};
use tempfile::TempDir;
use tilee_kit::clients::{Client, PastProxies};
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Kit, Log, Sent, Tuning};
use tilee_web::{ForAnybody, Loads, Ports, Serving};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{Instant, sleep, timeout};

struct Hub {
    page: u16,
    tiles: u16,
    serving: Serving,
    _kit: Arc<Kit>,
    _data: TempDir,
}

/// One that no connection of another test gets meanwhile, as the system gives those numbers from 32,768 on.
async fn free_port() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(21_000);
    loop {
        let port = NEXT.fetch_add(1, Ordering::Relaxed);
        if TcpListener::bind(("127.0.0.1", port)).await.is_ok() {
            return port;
        }
    }
}

async fn read(page: u16, tiles: u16, proxy: &str, data: &TempDir) -> (Arc<Kit>, Ports) {
    let (page, tiles) = (page.to_string(), tiles.to_string());
    let env: Env = [
        ("DATA_DIR", data.path().to_str().unwrap()),
        ("PORT", &page),
        ("WIDGET_PORT", &tiles),
        ("PUBLIC_ORIGIN", "https://tilee.example"),
        ("WIDGET_ORIGIN", "https://tiles.example"),
        ("ALLOWED_HOSTS", "hub:4400"),
        ("TRUSTED_PROXIES", proxy),
    ]
    .into_iter()
    .collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
    let ports = Ports::read(&env, &kit.settings).unwrap();
    (kit, ports)
}

async fn hub() -> Hub {
    hub_behind("127.0.0.1").await
}

/// One whose operator named this proxy.
async fn hub_behind(proxy: &str) -> Hub {
    let data = tempfile::tempdir().unwrap();
    let (page, tiles) = (free_port().await, free_port().await);
    let (kit, ports) = read(page, tiles, proxy, &data).await;
    let large = data.path().join("large");
    std::fs::write(&large, vec![b'x'; 40 << 20]).unwrap();
    let loads = ForAnybody::default();
    let the_page = Router::new()
        .route("/api/client", get(async |client: Client| format!("{client:?}")))
        .route("/api/past", get(async |past: Option<Extension<PastProxies>>| past.is_some().to_string()))
        .route("/api/small", put(async |sent: Sent| -> Answer<String> { Ok(format!("{} bytes", sent.bytes(10).await?.len())) }))
        .route("/api/refuses", put(async || "no"))
        .route("/api/slow", get(async || sleep(Duration::from_secs(20)).await))
        .route("/api/soon", get(async || sleep(Duration::from_millis(300)).await))
        .fallback(async || "the page");
    let the_tiles =
        Router::new().route("/large", get(async move |to: Loads| loads.send(to, &large, HeaderMap::new()).await)).route("/{tile}", get(async |Path(tile): Path<String>| tile));
    let serving = ports.listen().await.unwrap().serve(&kit, the_page, the_tiles, |name| name == "ann.example");
    Hub { page, tiles, serving, _kit: kit, _data: data }
}

/// A connection that says what it is asked in one piece.
struct Connection(TcpStream);

impl Connection {
    async fn to(port: u16) -> Self {
        Self(TcpStream::connect(("127.0.0.1", port)).await.unwrap())
    }

    async fn sends(&mut self, text: &str) {
        self.0.write_all(text.as_bytes()).await.unwrap();
    }

    /// The next answer: its first line, its headers and its body, which has a length.
    async fn answer(&mut self) -> (String, String, String) {
        let mut head = Vec::new();
        while !head.ends_with(b"\r\n\r\n") {
            head.push(self.0.read_u8().await.unwrap());
        }
        let head = String::from_utf8(head).unwrap();
        let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")).map_or(0, |length| length.parse().unwrap());
        let mut body = vec![0; length];
        self.0.read_exact(&mut body).await.unwrap();
        let (first, headers) = head.split_once("\r\n").unwrap();
        (first.trim_start_matches("HTTP/1.1 ").to_owned(), headers.to_owned(), String::from_utf8(body).unwrap())
    }

    async fn asks(&mut self, text: &str) -> (String, String) {
        self.sends(text).await;
        let (first, _, body) = self.answer().await;
        (first, body)
    }

    async fn is_over(&mut self) -> bool {
        matches!(timeout(Duration::from_secs(5), self.0.read(&mut [0; 1])).await, Ok(Ok(0) | Err(_)))
    }
}

fn is(status: &str, body: &str) -> (String, String) {
    (status.to_owned(), body.to_owned())
}

#[tokio::test]
async fn each_port_answers_under_its_own_names() {
    let hub = hub().await;
    let mut page = Connection::to(hub.page).await;
    let here = format!("LOCALHOST:{}", hub.page);
    for name in ["tilee.example", "hub:4400"] {
        assert_eq!(page.asks(&format!("GET /ann HTTP/1.1\r\nHost: {name}\r\n\r\n")).await, is("200 OK", "the page"), "{name}");
    }
    for name in ["tiles.example", "ann.example", "tilee.example:4400", "", "tilee.example\r\nHost: tilee.example"] {
        let (status, body) = page.asks(&format!("GET /api/client HTTP/1.1\r\nHost: {name}\r\n\r\n")).await;
        assert!(status == "421 Misdirected Request" && body.starts_with("Unknown host \""), "{name}: {status} {body}");
    }
    // The page itself is only at its own address.
    page.sends(&format!("GET /ann?as=bob HTTP/1.1\r\nHost: {here}\r\n\r\n")).await;
    let (status, headers, _) = page.answer().await;
    assert!(status == "307 Temporary Redirect" && headers.contains("location: https://tilee.example/ann?as=bob\r\n"), "{status} {headers}");
    assert_eq!(page.asks(&format!("GET /api/client HTTP/1.1\r\nHost: {here}\r\n\r\n")).await.0, "200 OK");

    let mut tiles = Connection::to(hub.tiles).await;
    for name in ["tiles.example", "ann.example", &format!("127.0.0.1:{}", hub.tiles)] {
        assert_eq!(tiles.asks(&format!("GET /todo HTTP/1.1\r\nHost: {name}\r\n\r\n")).await, is("200 OK", "todo"), "{name}");
    }
    assert_eq!(tiles.asks("GET /todo HTTP/1.1\r\nHost: tilee.example\r\n\r\n").await, is("421 Misdirected Request", "Unknown host \"tilee.example\""));
}

#[tokio::test]
async fn a_request_has_the_client_that_the_proxy_names() {
    let hub = hub().await;
    let mut page = Connection::to(hub.page).await;
    let (_, client) = page.asks("GET /api/client HTTP/1.1\r\nHost: hub:4400\r\nX-Forwarded-For: 203.0.113.9, 198.51.100.7\r\n\r\n").await;
    assert_eq!(client, "V4(198.51.100.7)");
    assert_eq!(page.asks("GET /api/client HTTP/1.1\r\nHost: hub:4400\r\n\r\n").await.1, "V4(127.0.0.1)");
}

#[tokio::test]
async fn a_request_that_came_past_the_proxies_says_so_whatever_its_headers_say() {
    for (proxy, is_past) in [("127.0.0.1", "false"), ("192.0.2.1", "true"), ("", "false")] {
        let hub = hub_behind(proxy).await;
        let mut page = Connection::to(hub.page).await;
        for header in ["", "X-Forwarded-For: 192.0.2.1\r\n"] {
            assert_eq!(page.asks(&format!("GET /api/past HTTP/1.1\r\nHost: hub:4400\r\n{header}\r\n")).await.1, is_past, "{proxy}");
        }
    }
}

#[tokio::test]
async fn whoever_is_refused_hears_it_also_while_they_still_send() {
    let hub = hub().await;
    let mut page = Connection::to(hub.page).await;
    let body = "x".repeat(8 << 20);
    for (path, status) in [("/api/small", "413 Payload Too Large"), ("/api/refuses", "200 OK")] {
        // All of it is sent before the answer is read, and the connection goes on.
        assert_eq!(page.asks(&format!("PUT {path} HTTP/1.1\r\nHost: hub:4400\r\nContent-Length: {}\r\n\r\n{body}", body.len())).await.0, status);
        assert_eq!(page.asks("PUT /api/small HTTP/1.1\r\nHost: hub:4400\r\nContent-Length: 3\r\n\r\nabc").await, is("200 OK", "3 bytes"));
    }
    // Whoever sends on without an end is held up. They can read the answer, and then the connection ends.
    let mut endless = Connection::to(hub.page).await;
    endless.sends("PUT /api/refuses HTTP/1.1\r\nHost: hub:4400\r\nContent-Length: 1000000000\r\n\r\n").await;
    let mut taken = 0;
    let mut sends = async |endless: &mut Connection, long| {
        let sends = async {
            while endless.0.write_all(body.as_bytes()).await.is_ok() {
                taken += 1;
            }
        };
        timeout(long, sends).await.is_ok()
    };
    assert!(!sends(&mut endless, Duration::from_millis(300)).await);
    assert_eq!(endless.answer().await.0, "200 OK");
    assert!(sends(&mut endless, Duration::from_secs(10)).await, "it goes on after the answer");
    assert!(taken < 100, "it took all of it");
    // Nobody is told to go on whose body is not wanted.
    page.sends("PUT /api/refuses HTTP/1.1\r\nHost: hub:4400\r\nContent-Length: 3\r\nExpect: 100-continue\r\n\r\n").await;
    assert_eq!(page.answer().await.0, "200 OK");
}

#[tokio::test]
async fn a_file_ends_with_its_connection() {
    let hub = hub().await;
    let mut held = Vec::new();
    let ask = "GET /large HTTP/1.1\r\nHost: tiles.example\r\n\r\n";
    for _ in 0..8 {
        let mut one = Connection::to(hub.tiles).await;
        one.sends(ask).await;
        assert_eq!(one.0.read_u8().await.unwrap(), b'H');
        held.push(one);
    }
    let mut next = Connection::to(hub.tiles).await;
    assert_eq!(next.asks(ask).await.0, "503 Service Unavailable");
    held.pop();
    let until = Instant::now() + Duration::from_secs(5);
    while next.asks("GET /large HTTP/1.1\r\nHost: tiles.example\r\nRange: x\r\n\r\n").await.0 != "200 OK" {
        assert!(Instant::now() < until, "the place is still taken");
        sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn stops_after_the_last_requests() {
    let hub = hub().await;
    let mut idle = Connection::to(hub.page).await;
    assert_eq!(idle.asks("GET / HTTP/1.1\r\nHost: tilee.example\r\n\r\n").await, is("200 OK", "the page"));
    let (mut soon, mut slow) = (Connection::to(hub.page).await, Connection::to(hub.page).await);
    soon.sends("GET /api/soon HTTP/1.1\r\nHost: hub:4400\r\n\r\n").await;
    slow.sends("GET /api/slow HTTP/1.1\r\nHost: hub:4400\r\n\r\n").await;
    sleep(Duration::from_millis(100)).await;

    let began = Instant::now();
    let (answer, ()) = tokio::join!(soon.answer(), hub.serving.stop());
    assert_eq!(answer.0, "200 OK");
    assert!(began.elapsed() >= Duration::from_millis(900) && began.elapsed() < Duration::from_secs(4), "{:?}", began.elapsed());
    assert!(idle.is_over().await && slow.is_over().await);
    assert!(TcpStream::connect(("127.0.0.1", hub.page)).await.is_err());
}

#[tokio::test]
async fn says_which_port_is_taken() {
    let data = tempfile::tempdir().unwrap();
    let other = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let taken = other.local_addr().unwrap().port();
    let (_kit, ports) = read(free_port().await, taken, "127.0.0.1", &data).await;
    let Err(error) = ports.listen().await else { panic!("it is taken") };
    assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
    assert!(error.to_string().starts_with(&format!("cannot listen on 127.0.0.1 port {taken}: ")), "{error}");
}
