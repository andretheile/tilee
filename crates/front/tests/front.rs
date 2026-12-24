//! The front between a caller's plain connection and a stand-in for the hub.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tempfile::TempDir;
use tilee_log::Log;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixListener, UnixSocket, UnixStream};
use tokio::task::JoinHandle;
use tokio::time::timeout;

const SOON: Duration = Duration::from_secs(5);

struct World {
    folder: TempDir,
    link: UnixStream,
    page: SocketAddr,
    tiles: SocketAddr,
    front: JoinHandle<anyhow::Result<()>>,
}

async fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port()
}

/// Starts a front on two ports and leaves its first report to the test.
async fn start(page: u16, tiles: u16) -> World {
    let folder = tempfile::tempdir().unwrap();
    let link = UnixListener::bind(folder.path().join("link.sock")).unwrap();
    for name in ["page.sock", "tiles.sock"] {
        tokio::spawn(hub(UnixListener::bind(folder.path().join(name)).unwrap(), name));
    }
    let path = folder.path().to_owned();
    let front = tokio::spawn(async move { tilee_front::run(&path, Log::new(Box::new(|line| eprintln!("{line}")))).await });
    let (mut link, _) = link.accept().await.unwrap();
    let wanted = format!(
        r#"{{"host":"127.0.0.1","page":{page},"tiles":{tiles},"headersMs":300,"shell":{{"folder":{:?},"hosts":["x"],"headers":[["x-robots-tag","noindex"]]}}}}"#,
        folder.path().join("shell")
    );
    order(&mut link, 1, wanted.as_bytes()).await;
    World { folder, link, page: ([127, 0, 0, 1], page).into(), tiles: ([127, 0, 0, 1], tiles).into(), front }
}

/// A front that listens. Another test may take a port before the front has it, so it is asked again with two others.
async fn world() -> World {
    for _ in 0..10 {
        let mut world = start(free_port().await, free_port().await).await;
        let (kind, body) = world.report().await;
        let body = String::from_utf8(body).unwrap();
        if kind == 1 && body.is_empty() {
            return world;
        }
        assert!(kind == 2 && body.contains(r#""code":"EADDRINUSE""#), "{kind}: {body}");
    }
    panic!("no two ports were free")
}

async fn order(link: &mut UnixStream, kind: u8, body: &[u8]) {
    link.write_u32(1 + body.len() as u32).await.unwrap();
    link.write_u8(kind).await.unwrap();
    link.write_all(body).await.unwrap();
}

impl World {
    async fn report(&mut self) -> (u8, Vec<u8>) {
        let read = async {
            let mut body = vec![0; self.link.read_u32().await.unwrap() as usize - 1];
            let kind = self.link.read_u8().await.unwrap();
            self.link.read_exact(&mut body).await.unwrap();
            (kind, body)
        };
        timeout(SOON, read).await.expect("a report")
    }

    async fn connect(&self, request: &str) -> TcpStream {
        let mut caller = TcpStream::connect(self.page).await.unwrap();
        caller.write_all(request.as_bytes()).await.unwrap();
        caller
    }

    /// The whole answer to a request after which the connection closes.
    async fn ask(&self, request: &str) -> String {
        rest(self.connect(request).await).await
    }
}

async fn rest(mut caller: TcpStream) -> String {
    let mut answer = String::new();
    timeout(SOON, caller.read_to_string(&mut answer)).await.expect("an end").unwrap();
    answer
}

async fn until(caller: &mut TcpStream, wanted: &str) -> String {
    let mut seen = Vec::new();
    timeout(SOON, async {
        while !String::from_utf8_lossy(&seen).contains(wanted) {
            assert_ne!(caller.read_buf(&mut seen).await.unwrap(), 0, "ended before {wanted:?}: {:?}", String::from_utf8_lossy(&seen));
        }
    })
    .await
    .expect(wanted);
    String::from_utf8(seen).unwrap()
}

/// `/live/<id>` opens a stream, `/early` answers before the body came, the rest says what arrived.
async fn hub(listener: UnixListener, name: &'static str) {
    loop {
        let (connection, _) = listener.accept().await.unwrap();
        let service = service_fn(async move |request: Request<Incoming>| Ok::<_, Infallible>(answer(name, request).await));
        tokio::spawn(hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(connection), service));
    }
}

async fn answer(site: &str, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let path = request.uri().path().to_owned();
    if let Some(id) = path.strip_prefix("/live/") {
        return Response::builder().header("tilee-stream", id).header("content-type", "text/event-stream").body(Full::default()).unwrap();
    }
    if path.starts_with("/document") {
        // As the hub does: the version is the document's, and a caller that holds it gets no body.
        let version = if request.uri().query() == Some("new") { "v2" } else { "v1" };
        let held = request.headers().get("if-none-match").map_or("", |held| held.to_str().unwrap()).to_owned();
        let known = held.contains(&format!("\"{version}\""));
        let answer = Response::builder()
            .status(if known { StatusCode::NOT_MODIFIED } else { StatusCode::OK })
            .header("tilee-document", "alice")
            .header("etag", format!("\"{version}\""))
            .header("cache-control", if path == "/document/preview" { "no-store" } else { "private, no-cache" })
            .header("x-held", held);
        return answer.body(Full::from(if known { String::new() } else { format!("{version} {}", "of a tile. ".repeat(500)) })).unwrap();
    }
    if path.starts_with("/file/") {
        // The query is the place.
        return Response::builder().header("tilee-file", request.uri().query().unwrap()).header("content-type", "image/png").body(Full::default()).unwrap();
    }
    if path == "/early" {
        return Response::builder().status(StatusCode::PAYLOAD_TOO_LARGE).body(Full::from("too large")).unwrap();
    }
    let mut said = format!("{site} {} {}\n", request.method(), request.uri());
    for (name, value) in request.headers() {
        said += &format!("{name}={}\n", value.to_str().unwrap());
    }
    let body = request.into_body().collect().await.unwrap().to_bytes();
    said += &format!("body={}\n", String::from_utf8_lossy(&body));
    Response::builder().header("set-cookie", "a=1").header("set-cookie", "b=2").body(Full::from(said)).unwrap()
}

#[tokio::test]
async fn a_request_and_its_answer_go_through_as_they_are() {
    let world = world().await;
    let answer = world
        .ask("POST /api/x%2Fy?a=1&b=%20? HTTP/1.1\r\nHost: Tilee.app\r\nCookie: s=1\r\nTilee-Peer: 6.6.6.6\r\nX-Forwarded-For: 9.9.9.9\r\nConnection: close, X-Hop\r\nX-Hop: 1\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n")
        .await;
    assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    for said in [
        "page.sock POST /api/x%2Fy?a=1&b=%20?\n",
        "host=Tilee.app\n",
        "cookie=s=1\n",
        "tilee-peer=127.0.0.1\n",
        "x-forwarded-for=9.9.9.9\n",
        "body=abcde\n",
        "set-cookie: a=1\r\n",
        "set-cookie: b=2\r\n",
    ] {
        assert!(answer.contains(said), "{said:?} is not in {answer}");
    }
    assert!(!answer.contains("6.6.6.6") && !answer.contains("x-hop"), "{answer}");
}

#[tokio::test]
async fn a_file_of_the_build_is_answered_without_the_hub() {
    let world = world().await;
    let assets = world.folder.path().join("shell/assets");
    std::fs::create_dir_all(&assets).unwrap();
    for (name, content) in [("a-1.js", "long, long script"), ("a-1.js.br", "short"), ("b-1.mp4", "0123456789")] {
        std::fs::write(assets.join(name), content).unwrap();
    }
    std::fs::write(world.folder.path().join("shell/index.html"), "a template").unwrap();
    let ask = async |line: &str, headers: &str| world.ask(&format!("{line} HTTP/1.1\r\nhost: x\r\n{headers}connection: close\r\n\r\n")).await;

    let whole = ask("GET /assets/a-1.js?v=1", "").await;
    assert!(whole.starts_with("HTTP/1.1 200 ") && whole.ends_with("\r\n\r\nlong, long script"), "{whole}");
    for header in [
        "content-type: text/javascript; charset=utf-8",
        "cache-control: public, max-age=31536000, immutable",
        "vary: Accept-Encoding",
        "x-robots-tag: noindex",
        "content-length: 17",
    ] {
        assert!(whole.contains(header), "{header} in {whole}");
    }
    // The gzip of the file is not there and not made here: the build has every one that saves something.
    assert!(ask("GET /assets/a-1.js", "accept-encoding: gzip\r\n").await.ends_with("long, long script"));
    let compressed = ask("GET /assets/a-1.js", "accept-encoding: gzip, br\r\n").await;
    assert!(compressed.contains("content-encoding: br\r\n") && compressed.ends_with("\r\n\r\nshort"), "{compressed}");
    let etag = compressed.lines().find_map(|line| line.strip_prefix("etag: ")).unwrap();
    let held = ask("GET /assets/a-1.js", &format!("accept-encoding: br\r\nif-none-match: {etag}\r\n")).await;
    assert!(held.starts_with("HTTP/1.1 304 ") && held.ends_with("\r\n\r\n"), "{held}");
    let head = ask("HEAD /assets/a-1.js", "").await;
    assert!(head.contains("content-length: 17\r\n") && head.ends_with("\r\n\r\n"), "{head}");
    let film = ask("GET /assets/b-1.mp4", "range: bytes=2-4\r\n").await;
    assert!(film.starts_with("HTTP/1.1 206 ") && film.contains("content-range: bytes 2-4/10\r\n") && film.ends_with("\r\n\r\n234"), "{film}");

    // Everything else is the hub's: what is no file, the page's document, another host, another method.
    for line in ["GET /assets/gone-1.js", "GET /assets/a-1.js.br", "GET /index.html", "GET /../front.sock", "POST /assets/a-1.js"] {
        let passed = ask(line, "content-length: 0\r\n").await;
        assert!(passed.contains(&format!("page.sock {line}")), "{line}: {passed}");
    }
    let elsewhere = world.ask("GET /assets/a-1.js HTTP/1.1\r\nhost: y\r\nconnection: close\r\n\r\n").await;
    assert!(elsewhere.contains("page.sock GET /assets/a-1.js"), "{elsewhere}");
}

#[tokio::test]
async fn requests_wait_for_a_hub_that_is_busy() {
    let world = world().await;
    let socket = world.folder.path().join("page.sock");
    std::fs::remove_file(&socket).unwrap();
    let short_queue = UnixSocket::new_stream().unwrap();
    short_queue.bind(&socket).unwrap();
    let listener = short_queue.listen(1).unwrap();
    let mut callers = Vec::new();
    for _ in 0..20 {
        callers.push(world.connect("GET /api/x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").await);
    }
    // By now each of them has asked for its connection to the hub, which takes none.
    tokio::time::sleep(Duration::from_millis(200)).await;
    tokio::spawn(hub(listener, "page.sock"));
    for caller in callers {
        let answer = rest(caller).await;
        assert!(answer.starts_with("HTTP/1.1 200 OK\r\n"), "{answer}");
    }
}

#[tokio::test]
async fn a_document_is_compressed_and_kept_here() {
    let mut world = world().await;
    let ask = async |path: &str, headers: &str| {
        let mut caller = TcpStream::connect(world.tiles).await.unwrap();
        caller.write_all(format!("GET {path} HTTP/1.1\r\nHost: x\r\n{headers}Connection: close\r\n\r\n").as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        timeout(SOON, caller.read_to_end(&mut answer)).await.expect("an end").unwrap();
        let body = answer.windows(4).position(|four| four == b"\r\n\r\n").unwrap() + 4;
        (String::from_utf8(answer[..body].to_vec()).unwrap(), answer[body..].to_vec())
    };
    let read = |body: &[u8]| String::from_utf8(zstd::decode_all(body).unwrap()).unwrap();
    let zstd = "Accept-Encoding: gzip, zstd\r\n";

    let (head, body) = ask("/document?a", zstd).await;
    assert!(head.starts_with("HTTP/1.1 200 ") && head.contains("content-encoding: zstd\r\n") && head.contains("etag: \"v1-zstd\"\r\n"), "{head}");
    assert!(head.contains("vary: Accept-Encoding\r\n") && head.contains("x-held: \r\n") && !head.contains("tilee-"), "{head}");
    assert!(read(&body).starts_with("v1 of a tile. "));

    // Again: the hub hears which version is here, and only says that it is still the one.
    let (head, again) = ask("/document?a", zstd).await;
    assert!(head.starts_with("HTTP/1.1 200 ") && head.contains("x-held: \"v1\"\r\n") && head.contains("content-type: text/html; charset=utf-8\r\n"), "{head}");
    assert_eq!(again, body);

    // A caller that holds it, in whatever encoding, gets none.
    let (head, none) = ask("/document?a", &format!("{zstd}If-None-Match: W/\"v1-br\"\r\n")).await;
    assert!(head.starts_with("HTTP/1.1 304 ") && head.contains("etag: \"v1-br\"\r\n") && none.is_empty(), "{head}");
    // One that holds another version gets this one.
    let (head, again) = ask("/document?a", &format!("{zstd}If-None-Match: \"v0-zstd\"\r\n")).await;
    assert!(head.starts_with("HTTP/1.1 200 ") && head.contains("x-held: \"v0\", \"v1\"\r\n") && again == body, "{head}");

    let (head, new) = ask("/document?new", zstd).await;
    assert!(head.contains("etag: \"v2-zstd\"\r\n") && read(&new).starts_with("v2 "), "{head}");
    let (head, plain) = ask("/document?a", "").await;
    assert!(!head.contains("content-encoding") && head.contains("etag: \"v1\"\r\n") && plain.starts_with(b"v1 of a tile. "), "{head}");

    // What nobody may keep is not kept here either.
    for _ in 0..2 {
        let (head, body) = ask("/document/preview", zstd).await;
        assert!(head.contains("x-held: \r\n") && read(&body).starts_with("v1 "), "{head}");
    }

    // The account is deleted.
    order(&mut world.link, 6, b"alice").await;
    let forgotten = async { while !ask("/document?a", zstd).await.0.contains("x-held: \r\n") {} };
    timeout(SOON, forgotten).await.expect("nothing kept");
}

#[tokio::test]
async fn a_file_the_hub_hands_out_comes_from_the_disk() {
    let world = world().await;
    let content = "0123456789".repeat(30_000);
    let place = world.folder.path().join("ä photo");
    std::fs::write(&place, &content).unwrap();
    let place = place.to_str().unwrap().replace('ä', "%C3%A4").replace(' ', "%20");
    let ask = async |method: &str, place: &str| world.ask(&format!("{method} /file/?{place} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n")).await;

    let answer = ask("GET", &place).await;
    let (head, body) = answer.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200") && head.contains("content-type: image/png") && head.contains("content-length: 300000"), "{head}");
    assert!(!head.contains("tilee-file"), "{head}");
    assert!(body == content);

    let answer = ask("HEAD", &place).await;
    assert!(answer.contains("content-length: 300000") && answer.ends_with("\r\n\r\n"), "{answer}");

    for gone in [format!("{place}-gone"), world.folder.path().to_str().unwrap().to_owned()] {
        let answer = ask("GET", &gone).await;
        assert!(answer.starts_with("HTTP/1.1 404") && answer.contains("no-store") && answer.contains("file_gone") && !answer.contains(&gone), "{answer}");
    }
}

#[tokio::test]
async fn a_refusal_reaches_a_caller_that_still_sends() {
    let world = world().await;
    let answer = world.ask("PUT /early HTTP/1.1\r\nHost: a\r\nContent-Length: 1000000\r\n\r\nthe first bytes").await;
    assert!(answer.starts_with("HTTP/1.1 413 ") && answer.ends_with("too large"), "{answer}");
}

#[tokio::test]
async fn the_hub_says_what_goes_to_which_stream() {
    let mut world = world().await;
    let mut callers = Vec::new();
    for id in 1..=2u32 {
        order(&mut world.link, 2, &id.to_be_bytes()).await;
        callers.push(world.connect(&format!("GET /live/{id} HTTP/1.1\r\nHost: a\r\n\r\n")).await);
    }
    let both = [&2u32.to_be_bytes()[..], &1u32.to_be_bytes(), &2u32.to_be_bytes(), b"data: both\n\n"].concat();
    order(&mut world.link, 3, &both).await;
    for caller in &mut callers {
        let head = until(caller, "data: both\n\n").await;
        assert!(head.contains("content-type: text/event-stream\r\n") && !head.contains("tilee-stream") && !head.contains("content-length"), "{head}");
    }

    // One reader leaves, and the hub ends the other.
    drop(callers.remove(0));
    assert_eq!(world.report().await, (3, 1u32.to_be_bytes().to_vec()));
    order(&mut world.link, 3, &[&1u32.to_be_bytes()[..], &2u32.to_be_bytes(), b"data: last\n\n"].concat()).await;
    order(&mut world.link, 4, &2u32.to_be_bytes()).await;
    let last = until(&mut callers[0], "\r\n0\r\n\r\n").await;
    assert!(last.contains("data: last\n\n"), "{last}");

    order(&mut world.link, 5, b"").await;
    timeout(SOON, world.front).await.expect("the front ends").unwrap().unwrap();
    assert_eq!(rest(callers.remove(0)).await, "", "the connection closes with it");
}

#[tokio::test]
async fn a_reader_that_takes_nothing_is_cut() {
    let mut world = world().await;
    order(&mut world.link, 2, &1u32.to_be_bytes()).await;
    let mut caller = world.connect("GET /live/1 HTTP/1.1\r\nHost: a\r\n\r\n").await;
    until(&mut caller, "\r\n\r\n").await;
    let large = [&1u32.to_be_bytes()[..], &1u32.to_be_bytes(), &vec![b'x'; 1024 * 1024]].concat();
    for _ in 0..24 {
        order(&mut world.link, 3, &large).await;
    }
    assert_eq!(world.report().await, (3, 1u32.to_be_bytes().to_vec()));
    let mut taken = Vec::new();
    timeout(SOON, async { while caller.read_buf(&mut taken).await.is_ok_and(|read| read > 0) {} }).await.expect("the connection is cut");
}

#[tokio::test]
async fn slow_headers_end_the_connection() {
    let world = world().await;
    let caller = world.connect("GET / HTTP/1.1\r\nHost: a\r\nX-Sl").await;
    rest(caller).await;
}

#[tokio::test]
async fn a_port_that_is_taken_is_said_with_its_reason() {
    let taken = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = taken.local_addr().unwrap().port();
    let mut world = start(port, free_port().await).await;
    let (kind, body) = world.report().await;
    let body = String::from_utf8(body).unwrap();
    assert!(kind == 2 && body.contains(r#""code":"EADDRINUSE""#) && body.contains(&port.to_string()), "{body}");
    timeout(SOON, world.front).await.unwrap().unwrap().unwrap();
}

#[tokio::test]
async fn the_front_ends_with_the_hub() {
    let world = world().await;
    drop(world.link);
    timeout(SOON, world.front).await.unwrap().unwrap().unwrap();
}
