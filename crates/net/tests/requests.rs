//! Requests to stand-ins on this machine: which are made, what they carry, and every way they can fail.

use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use tilee_net::header::{ACCEPT, AUTHORIZATION, HeaderValue, LOCATION};
use tilee_net::{Answer, Ask, Failure, File, Lookup, Net, NotOpened, Parts, Reach, StatusCode, Url};
use tilee_stand_ins::{Asked, Certificate, Reply, Web};

const SOON: Duration = Duration::from_secs(5);
const HERE: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const INSIDE: IpAddr = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5));

/// Finds `*.test` on this machine and `mixed.test` inside as well, and nothing else.
fn lookup() -> Lookup {
    Lookup::new(|host, port| async move {
        match &host[..] {
            "mixed.test" => Ok(vec![(HERE, port).into(), (INSIDE, port).into()]),
            name if name.ends_with(".test") => Ok(vec![(HERE, port).into()]),
            _ => Err(io::ErrorKind::NotFound.into()),
        }
    })
}

struct World {
    web: Web,
    net: Net,
}

impl World {
    fn url(&self, host: &str, path: &str) -> Url {
        format!("https://{host}:{}{path}", self.web.address.port()).parse().unwrap()
    }

    async fn ask(&self, path: &str) -> Result<Answer, Failure> {
        self.net.ask(Ask::get(self.url("out.test", path)), SOON).await
    }

    async fn file(&self, path: &str) -> Result<String, Failure> {
        self.net.file(&self.url("out.test", path), &FILE).await.map(|bytes| String::from_utf8(bytes.to_vec()).unwrap())
    }
}

const FILE: File = File { client: "Tilee-test/1", accept: "text/plain", stays: "a file is", within: SOON, most: 1024 };

/// A way out that ends at the stand-ins, and trusts their certificates beside the public authorities.
fn net(trusted: &[&Certificate]) -> Net {
    let authorities = trusted.iter().map(|certificate| certificate.pem()).collect();
    Net::new(Parts { reach: Reach::only(|address| address == HERE), lookup: lookup(), authorities, ..Parts::default() }).unwrap()
}

async fn world() -> World {
    let certificate = Certificate::of(&["out.test", "mixed.test", "127.0.0.1"]);
    let web = Web::start(Some(&certificate), answer).await;
    World { net: net(&[&certificate]), web }
}

async fn answer(asked: Asked) -> Reply {
    let chunked = |chunks: usize| {
        [
            &b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n"[..],
            &b"64\r\n".iter().copied().chain([b'b'; 100]).chain(*b"\r\n").collect::<Vec<_>>().repeat(chunks),
            b"0\r\n\r\n",
        ]
        .concat()
    };
    match &asked.path[..] {
        "/file" => Reply::ok("what it holds"),
        "/said?a=1&b=%20" => Reply::ok(asked.body),
        "/moved" => Reply::status(302).with("location", "https://out.test/file"),
        "/packed" => Reply::ok("x").with("content-encoding", "gzip"),
        "/exact" => Reply::ok([b'a'; 1024]),
        "/large" => Reply::ok([b'a'; 1025]),
        "/chunked" => Reply::Raw(chunked(10)),
        "/chunked-large" => Reply::Raw(chunked(11)),
        "/cut" => Reply::Raw(b"HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nhalf".to_vec()),
        "/left" => Reply::Raw(Vec::new()),
        "/garbage" => Reply::Raw(b"220 mail.test ESMTP\r\n".to_vec()),
        "/long-head" => Reply::ok("").with("x-long", "a".repeat(20_000)),
        "/silent" => Reply::Silence,
        _ => Reply::status(404),
    }
}

#[tokio::test]
async fn what_is_sent_is_what_was_named_and_the_name_stays_the_name() {
    let world = world().await;
    let mut ask = Ask::post(world.url("out.test", "/said?a=1&b=%20"), "application/json", "{}").with(ACCEPT, "text/plain");
    ask.headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer x"));
    let answer = world.net.ask(ask, SOON).await.unwrap();
    assert_eq!((answer.status, answer.host()), (StatusCode::OK, "out.test"));
    assert_eq!(&answer.bytes(10).await.unwrap()[..], b"{}");

    let [asked] = &world.web.asked()[..] else { panic!("one request") };
    assert_eq!((&asked.method[..], &asked.path[..], &asked.body[..]), ("POST", "/said?a=1&b=%20", &b"{}"[..]));
    let mut headers: Vec<_> = asked.headers.iter().map(|(name, value)| (&name[..], &value[..])).collect();
    headers.sort_unstable();
    let host = format!("out.test:{}", world.web.address.port());
    let expected = [
        ("accept", "text/plain"),
        ("accept-encoding", "identity"),
        ("authorization", "Bearer x"),
        ("connection", "close"),
        ("content-length", "2"),
        ("content-type", "application/json"),
        ("host", &host[..]),
    ];
    assert_eq!(headers, expected);
}

#[tokio::test]
async fn a_name_is_looked_up_once_and_the_connection_goes_where_that_said() {
    let certificate = Certificate::of(&["out.test"]);
    let web = Web::start(Some(&certificate), answer).await;
    let asked = Arc::new(AtomicUsize::new(0));
    let count = asked.clone();
    // Every answer after the first points inside, where nothing may go.
    let changing = Lookup::new(move |_, port| {
        let first = count.fetch_add(1, Ordering::SeqCst) == 0;
        async move { Ok(vec![(if first { HERE } else { INSIDE }, port).into()]) }
    });
    let net = Net::new(Parts { reach: Reach::only(|address| address == HERE), lookup: changing, authorities: vec![certificate.pem()], ..Parts::default() }).unwrap();
    let url: Url = format!("https://out.test:{}/file", web.address.port()).parse().unwrap();
    assert_eq!(&net.file(&url, &FILE).await.unwrap()[..], b"what it holds");
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert_eq!(net.file(&url, &FILE).await, Err(Failure::NotPublic("out.test".into())));
    assert_eq!(web.asked().len(), 1);
}

#[tokio::test]
async fn a_stand_in_answers_for_an_address_that_is_judged_as_the_one_out_there() {
    let certificate = Certificate::of(&["out.test", "93.184.215.14"]);
    let web = Web::start(Some(&certificate), answer).await;
    let out = "93.184.215.14:443".parse().unwrap();
    let lookup = Lookup::new(move |host, port| async move { Ok(vec![if host == "out.test" { out } else { (HERE, port).into() }]) });
    let net = Net::new(Parts { lookup, stands: [(out, web.address)].into(), authorities: vec![certificate.pem()], ..Parts::default() }).unwrap();
    for url in ["https://out.test/file", "https://93.184.215.14/file"] {
        assert_eq!(&net.file(&url.parse().unwrap(), &FILE).await.unwrap()[..], b"what it holds", "{url}");
    }
    assert_eq!(net.address("out.test", 443).await, Ok(web.address));
    // Where it stands itself is as closed as ever.
    let here = format!("https://here.test:{}/file", web.address.port()).parse().unwrap();
    assert_eq!(net.file(&here, &FILE).await, Err(Failure::NotPublic("here.test".into())));
}

#[tokio::test]
async fn nothing_inside_is_reached_for_somebody_else() {
    let world = world().await;
    let port = world.web.address.port();
    let public = Net::new(Parts { lookup: lookup(), ..Parts::default() }).unwrap();
    for (net, host) in [
        (&world.net, "mixed.test"),
        (&public, "out.test"),
        (&public, "127.0.0.1"),
        (&public, "[::1]"),
        (&public, "[::ffff:127.0.0.1]"),
        (&public, "2130706433"),
        (&public, "0x7f.1"),
    ] {
        let failure = net.ask(Ask::get(world.url(host, "/file")), SOON).await.unwrap_err();
        assert_eq!(failure.code(), "not_public", "{host}");
        assert!(!failure.may_have_arrived());
    }
    assert_eq!(world.net.address("mixed.test", 993).await, Err(NotOpened::NotPublic));
    assert_eq!(world.net.address("nowhere.example", 993).await, Err(NotOpened::Unknown));
    let plain = Ask::get(format!("http://out.test:{port}/file").parse().unwrap());
    assert_eq!(world.net.ask(plain, SOON).await.unwrap_err().to_string(), format!("http://out.test:{port}: it must be an https address"));
    assert_eq!(world.net.ask(Ask::get(world.url("nowhere.example", "/")), SOON).await.unwrap_err(), Failure::Lookup("nowhere.example".into()));
    assert!(world.web.asked().is_empty());
}

#[tokio::test]
async fn what_the_operator_set_is_reached_wherever_it_is_and_in_plain_too() {
    let web = Web::start(None, answer).await;
    let net = Net::new(Parts::default()).unwrap();
    for host in ["127.0.0.1", "localhost"] {
        let url: Url = format!("http://{host}:{}/file", web.address.port()).parse().unwrap();
        let answer = net.ask_configured(Ask::get(url), SOON).await.unwrap();
        assert_eq!(&answer.bytes(100).await.unwrap()[..], b"what it holds");
    }
    let other = net.ask_configured(Ask::get("ftp://127.0.0.1/file".parse().unwrap()), SOON).await;
    assert_eq!(other.unwrap_err().code(), "address");
}

#[tokio::test]
async fn a_certificate_has_to_be_right() {
    let port = |web: &Web| web.address.port();
    let own = Certificate::of(&["out.test"]);
    let web = Web::start(Some(&own), answer).await;
    let expired = Certificate::expired(&["out.test"]);
    let old = Web::start(Some(&expired), answer).await;
    let plain = Web::start(None, |_| async { Reply::ok("") }).await;

    let cases = [
        (net(&[&own]), "other.test", port(&web), "ERR_TLS_CERT_ALTNAME_INVALID"),
        (net(&[]), "out.test", port(&web), "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"),
        (net(&[&expired]), "out.test", port(&old), "CERT_HAS_EXPIRED"),
    ];
    for (net, host, port, why) in cases {
        let failure = net.ask(Ask::get(format!("https://{host}:{port}/file").parse().unwrap()), SOON).await.unwrap_err();
        assert_eq!(failure, Failure::Tls { host: host.into(), why });
        assert_eq!(failure.to_string(), format!("{host}: its certificate was not accepted ({why})"));
    }
    let not_tls = net(&[]).ask(Ask::get(format!("https://out.test:{}/file", port(&plain)).parse().unwrap()), Duration::from_millis(500)).await.unwrap_err();
    assert!(!not_tls.to_string().contains("answered"), "{not_tls}");
    for web in [web, old, plain] {
        assert!(web.asked().is_empty());
    }
}

#[tokio::test]
async fn a_file_is_what_the_address_itself_gives_within_its_bounds() {
    let world = world().await;
    assert_eq!(world.file("/file").await.unwrap(), "what it holds");
    assert_eq!(world.file("/exact").await.unwrap().len(), 1024);
    assert_eq!(world.file("/chunked").await.unwrap().len(), 1000);
    for (path, code, said) in [
        ("/moved", "redirect", "out.test answered 302, a redirect; a file is where its address says"),
        ("/gone", "status", "out.test answered 404"),
        ("/packed", "encoding", "out.test sent the file encoded (gzip)"),
        ("/large", "too_large", "/large is larger than 1024 bytes"),
        ("/chunked-large", "too_large", "/chunked-large is larger than 1024 bytes"),
        ("/cut", "connect", "out.test broke off"),
        ("/left", "connect", "out.test broke off"),
        ("/garbage", "connect", "out.test did not answer as a web server does"),
        ("/long-head", "connect", "out.test did not answer as a web server does"),
    ] {
        let failure = world.file(path).await.unwrap_err();
        assert_eq!((failure.code(), &failure.to_string()[..]), (code, said));
        assert!(failure.may_have_arrived());
    }
    // The redirect was not followed.
    assert_eq!(world.web.asked().iter().filter(|asked| asked.path == "/file").count(), 1);

    let asked = world.web.asked().len();
    for (address, problem) in [
        ("http://out.test/file", "it must be an https address"),
        ("https://a:b@out.test/file", "it may not carry a name or a password"),
        ("https://out.test/file?x=1", "it may not have a query or a fragment"),
        ("https://out.test/file#x", "it may not have a query or a fragment"),
    ] {
        let failure = world.net.file(&address.parse().unwrap(), &FILE).await.unwrap_err();
        assert!(matches!(failure, Failure::Address { problem: said, .. } if said == problem), "{address}");
    }
    assert_eq!(world.web.asked().len(), asked);
}

#[tokio::test]
async fn an_answer_says_itself_what_it_is() {
    let world = world().await;
    let answer = world.ask("/moved").await.unwrap();
    assert_eq!((answer.status, answer.header(LOCATION)), (StatusCode::FOUND, Some("https://out.test/file")));
    let mut answer = world.ask("/chunked-large").await.unwrap();
    // Read in pieces it has no bound but its reader's.
    let mut read = 0;
    while let Some(piece) = answer.piece().await.unwrap() {
        read += piece.len();
    }
    assert_eq!(read, 1100);
}

#[tokio::test]
async fn a_request_has_one_time_for_everything() {
    let world = world().await;
    let short = Duration::from_millis(300);
    let started = Instant::now();
    let failure = world.net.ask(Ask::get(world.url("out.test", "/silent")), short).await.unwrap_err();
    assert_eq!(failure.code(), "timeout");
    assert!(failure.may_have_arrived());

    let slow = Net::new(Parts { lookup: Lookup::new(|_, _| std::future::pending()), ..Parts::default() }).unwrap();
    assert_eq!(slow.ask(Ask::get(world.url("out.test", "/")), short).await.unwrap_err().code(), "timeout");
    assert!(started.elapsed() < Duration::from_secs(3));
    let failure = Failure::Timeout { host: "out.test".into(), within: Duration::from_secs(10) };
    assert_eq!(failure.to_string(), "out.test did not answer within 10 seconds");
}

#[tokio::test]
async fn nobody_there() {
    let world = world().await;
    let port = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
    let failure = world.net.ask(Ask::get(format!("https://out.test:{port}/").parse().unwrap()), SOON).await.unwrap_err();
    assert_eq!(failure.to_string(), "out.test could not be reached (ECONNREFUSED)");
    assert!(!failure.may_have_arrived());
    assert!(Net::new(Parts { authorities: vec![b"no certificate".to_vec()], ..Parts::default() }).is_err());
}

/// A name that leads to several machines has some that take every call and hang up, or never say a word.
#[tokio::test]
async fn the_next_address_is_asked_where_one_does_not_speak() {
    let certificate = Certificate::of(&["out.test"]);
    let web = Web::start(Some(&certificate), answer).await;
    let hangs_up = tokio::net::TcpListener::bind((HERE, 0)).await.unwrap();
    let says_nothing = tokio::net::TcpListener::bind((HERE, 0)).await.unwrap();
    let addresses = vec![hangs_up.local_addr().unwrap(), says_nothing.local_addr().unwrap(), web.address];
    let calls = tokio::spawn(async move {
        loop {
            drop(hangs_up.accept().await);
        }
    });
    let find = |addresses: Vec<std::net::SocketAddr>| Lookup::new(move |_, _| std::future::ready(Ok(addresses.clone())));
    let net = |addresses, trusted: &Certificate| {
        let parts = Parts { reach: Reach::only(|address| address == HERE), lookup: find(addresses), authorities: vec![trusted.pem()], ..Parts::default() };
        Net::new(Parts { patience: Duration::from_millis(800), ..parts }).unwrap()
    };
    let url: Url = "https://out.test/file".parse().unwrap();
    assert_eq!(&net(addresses.clone(), &certificate).file(&url, &FILE).await.unwrap()[..], b"what it holds");
    let refused = net(addresses[..1].to_vec(), &certificate).file(&url, &FILE).await;
    assert!(matches!(refused, Err(Failure::Connect { .. })), "{refused:?}");
    calls.abort();
}
