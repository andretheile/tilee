//! The rules of the service's two paths, with models that take no file: the answers, the limits, one request at a time with
//! at most 32 waiting, and a log that has neither a text nor a vector.

use std::net::SocketAddr;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_embed::{Hashed, LENGTH, Made, Model, Task, serve};
use tilee_log::Log;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{Instant, sleep, timeout};

struct Service {
    at: SocketAddr,
    log: Arc<Mutex<Vec<String>>>,
}

impl Service {
    async fn start<M: Model>(load: impl FnOnce() -> anyhow::Result<M> + Send + 'static) -> Self {
        let log = Arc::new(Mutex::new(Vec::new()));
        let lines = Arc::clone(&log);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = listener.local_addr().unwrap();
        tokio::spawn(serve(listener, load, Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))));
        Self { at, log }
    }

    async fn ready<M: Model>(model: M) -> Self {
        let service = Self::start(move || Ok(model)).await;
        while service.get("/healthz").await.0 != 200 {
            sleep(Duration::from_millis(5)).await;
        }
        service
    }

    /// Sends these bytes and reads what comes until the connection ends.
    async fn raw(&self, bytes: &[u8]) -> String {
        let mut to = TcpStream::connect(self.at).await.unwrap();
        // It may have ended the connection already.
        _ = to.write_all(bytes).await;
        let mut got = Vec::new();
        _ = to.read_to_end(&mut got).await;
        String::from_utf8_lossy(&got).into_owned()
    }

    async fn asked(&self, request: &[u8]) -> (u16, Value) {
        let got = self.raw(request).await;
        let (head, body) = got.split_once("\r\n\r\n").unwrap();
        (head[9..12].parse().unwrap(), serde_json::from_str(body).unwrap())
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        self.asked(format!("GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await
    }

    async fn post(&self, body: impl AsRef<[u8]>) -> (u16, Value) {
        self.asked(&request(body)).await
    }

    async fn embed(&self, task: &str, texts: &[&str]) -> (u16, Value) {
        self.post(json!({ "task": task, "texts": texts }).to_string()).await
    }

    fn log(&self) -> String {
        self.log.lock().unwrap().join("\n")
    }
}

fn request(body: impl AsRef<[u8]>) -> Vec<u8> {
    let body = body.as_ref();
    [format!("POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes(), body].concat()
}

fn code(answer: &Value) -> &str {
    answer["error"]["code"].as_str().unwrap()
}

fn vector(answer: &Value, at: usize) -> Vec<f64> {
    answer["vectors"][at].as_array().unwrap().iter().map(|number| number.as_f64().unwrap()).collect()
}

fn cosine(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

/// Begins with a text only when the test says so, and tells it which one it is.
struct Held {
    begun: Mutex<Sender<String>>,
    go: Mutex<Receiver<()>>,
}

impl Model for Held {
    fn name(&self) -> &str {
        "held"
    }

    fn vector(&self, _: Task, text: &str) -> anyhow::Result<Made> {
        self.begun.lock().unwrap().send(text.into())?;
        self.go.lock().unwrap().recv()?;
        anyhow::ensure!(text != "bad", "it cannot be read: {text}");
        Ok(Made { vector: vec![0.0; LENGTH], tokens: 1, is_cut: false })
    }
}

async fn held() -> (Arc<Service>, Sender<()>, Receiver<String>) {
    let ((begun, begins), (go, goes)) = (channel(), channel());
    (Arc::new(Service::ready(Held { begun: Mutex::new(begun), go: Mutex::new(goes) }).await), go, begins)
}

/// Asks, and comes back when the service has the request.
async fn asks(service: &Arc<Service>, task: &'static str, text: &str) -> tokio::task::JoinHandle<u16> {
    let (service, text) = (Arc::clone(service), text.to_owned());
    let asks = tokio::spawn(async move { service.embed(task, &[&text]).await.0 });
    sleep(Duration::from_millis(50)).await;
    asks
}

#[tokio::test]
async fn says_which_model_it_has() {
    let service = Service::ready(Hashed).await;
    assert_eq!(service.get("/healthz").await, (200, json!({ "ok": true, "model": "hash", "dim": 768 })));
    for path in ["/", "/v1/embed", "/healthz/x"] {
        assert_eq!(service.get(path).await.0, 404, "{path}");
    }
}

#[tokio::test]
async fn gives_a_vector_for_each_text_in_their_order() {
    let service = Service::ready(Hashed).await;
    let (status, made) = service.embed("document", &["weather forecast with rain", "a list of tasks", "weather forecast with rain"]).await;
    assert_eq!((status, &made["model"], &made["dim"], &made["truncated"]), (200, &json!("hash"), &json!(768), &json!([false, false, false])));
    for at in 0..3 {
        let vector = vector(&made, at);
        assert_eq!(vector.len(), 768);
        assert!((cosine(&vector, &vector) - 1.0).abs() < 1e-5);
    }
    assert_eq!(vector(&made, 0), vector(&made, 2));
    let asked = vector(&service.embed("query", &["Rain, forecast"]).await.1, 0);
    assert!(cosine(&asked, &vector(&made, 0)) > cosine(&asked, &vector(&made, 1)) + 0.3);
    assert_eq!(service.embed("query", &["x"; 16]).await.0, 200);
    // An empty text, any character, and half of one, which only JSON can hold.
    assert_eq!(service.post(r#"{"task":"document","texts":["","\u0000\ud800 €"]}"#).await.0, 200);
}

#[tokio::test]
async fn cuts_a_text_that_is_too_long_and_says_so() {
    let service = Service::ready(Hashed).await;
    let long: Vec<_> = (0..3000).map(|word| format!("w{word}")).collect();
    assert_eq!(service.embed("document", &["short", &long.join(" ")]).await.1["truncated"], json!([false, true]));
}

#[tokio::test]
async fn takes_nothing_but_a_task_and_texts() {
    let service = Service::ready(Hashed).await;
    let many = json!({ "task": "query", "texts": vec!["x"; 17] }).to_string();
    let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000));
    let bad = [
        "not json",
        "",
        "[]",
        r#"{"task":"query"}"#,
        r#"{"task":"query","texts":[]}"#,
        &many,
        r#"{"task":"other","texts":["x"]}"#,
        r#"{"task":"query","texts":"x"}"#,
        r#"{"task":"query","texts":[1]}"#,
        r#"{"task":"query","texts":["x"],"extra":true}"#,
        r#"{"task":"query","texts":["x"]"#,
        &deep,
    ];
    for body in bad {
        let (status, answer) = service.post(body).await;
        assert_eq!((status, code(&answer)), (400, "invalid_body"), "{body:.60}");
    }
    assert_eq!(service.post(b"\xff\xfe").await.0, 400);
    // Without a length it reads no body.
    let (status, answer) = service.asked(b"POST /v1/embed HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n").await;
    assert_eq!((status, code(&answer)), (400, "invalid_body"));
}

#[tokio::test]
async fn refuses_a_body_that_is_too_large() {
    let service = Service::ready(Hashed).await;
    let (status, answer) = service.embed("document", &[&"x".repeat(512 * 1024)]).await;
    assert_eq!((status, code(&answer)), (413, "too_large"));
    // It waits for none that does not come.
    let begun = service.asked(b"POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: 600000\r\n\r\n{");
    assert_eq!(timeout(Duration::from_secs(3), begun).await.unwrap().0, 413);
}

#[tokio::test(start_paused = true)]
async fn a_caller_that_sends_too_slowly_is_let_go() {
    let service = Service::ready(Hashed).await;
    for begins in ["POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{\"task\"", "POST /v1/embed HTTP/1.1\r\nHost"] {
        let from = Instant::now();
        service.raw(begins.as_bytes()).await;
        assert!(from.elapsed() < Duration::from_secs(11), "{begins}");
    }
    assert_eq!(service.embed("query", &["still here"]).await.0, 200);
}

#[tokio::test]
async fn survives_what_is_no_request() {
    let service = Service::ready(Hashed).await;
    let long = "a".repeat(700_000);
    service.raw(b"\0\x01\xffgarbage\r\n\r\n").await;
    service.raw(format!("POST /v1/embed HTTP/1.1\r\nHost: x\r\nX-Long: {long}\r\n\r\n").as_bytes()).await;
    service.raw(format!("GET /{long} HTTP/1.1\r\n\r\n").as_bytes()).await;
    let mut breaks_off = TcpStream::connect(service.at).await.unwrap();
    breaks_off.write_all(b"POST /v1/embed HTTP/1.1\r\nHost: x\r\nContent-Length: 40\r\n\r\n{\"task\":\"query\"").await.unwrap();
    drop(breaks_off);
    assert_eq!(service.embed("query", &["still here"]).await.0, 200);
}

#[tokio::test]
async fn the_log_has_neither_a_text_nor_a_vector() {
    let service = Service::ready(Hashed).await;
    service.embed("query", &["zebracorn weather"]).await;
    service.embed("document", &["title: zebracorn | text: zebracorn"]).await;
    service.post(r#"{"task":"query","texts":["zebracorn"],"x":1}"#).await;
    let log = service.log();
    // Without the time that a line begins with: 15:03:00.014 has a "0.0" too.
    let said: Vec<&str> = log.lines().map(|line| line.split_once(' ').unwrap().1).collect();
    assert!(!said.iter().any(|said| said.contains("zebracorn") || said.contains("0.0")), "{log}");
    assert!(log.contains(r#"embed task=query texts=1 characters="[17]" tokens="[2]" truncated=0 waited_ms="#), "{log}");
    assert!(log.contains("refused status=400 code=invalid_body"), "{log}");
}

#[tokio::test(flavor = "multi_thread")]
async fn works_on_one_at_a_time_and_on_searches_first() {
    let (service, go, begins) = held().await;
    let mut all = vec![asks(&service, "document", "d0").await, asks(&service, "document", "d1").await, asks(&service, "document", "d2").await];
    all.push(asks(&service, "query", "q").await);
    let mut order = vec![begins.recv().unwrap()];
    assert!(begins.try_recv().is_err());
    for _ in 0..3 {
        go.send(()).unwrap();
        order.push(begins.recv().unwrap());
    }
    go.send(()).unwrap();
    assert_eq!(order, ["d0", "q", "d1", "d2"]);
    for asked in all {
        assert_eq!(asked.await.unwrap(), 200);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn turns_away_who_would_wait_behind_32_others() {
    let (service, go, _begins) = held().await;
    let mut all = Vec::new();
    for at in 0..33 {
        let service = Arc::clone(&service);
        all.push(tokio::spawn(async move { service.embed("document", &[&format!("m{at}")]).await.0 }));
    }
    sleep(Duration::from_millis(500)).await;
    let (status, answer) = service.embed("query", &["one more"]).await;
    assert_eq!((status, code(&answer)), (503, "busy"));
    (0..33).for_each(|_| go.send(()).unwrap());
    for asked in all {
        assert_eq!(asked.await.unwrap(), 200);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn drops_a_request_whose_caller_went_away() {
    let (service, go, begins) = held().await;
    let first = asks(&service, "document", "first").await;
    let mut gone = TcpStream::connect(service.at).await.unwrap();
    gone.write_all(&request(r#"{"task":"document","texts":["gone"]}"#)).await.unwrap();
    sleep(Duration::from_millis(50)).await;
    drop(gone);
    let last = asks(&service, "document", "last").await;
    assert!(service.log().contains("gone task=document texts=1"));
    go.send(()).unwrap();
    go.send(()).unwrap();
    assert_eq!((first.await.unwrap(), last.await.unwrap()), (200, 200));
    assert_eq!(begins.try_iter().collect::<Vec<_>>(), ["first", "last"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn goes_on_after_a_text_that_the_model_cannot_read() {
    let (service, go, _begins) = held().await;
    go.send(()).unwrap();
    let (status, answer) = service.embed("query", &["bad"]).await;
    assert_eq!((status, code(&answer)), (500, "failed"));
    assert!(service.log().contains("failed task=query texts=1") && !service.log().contains("bad"));
    go.send(()).unwrap();
    assert_eq!(service.embed("query", &["good"]).await.0, 200);
}

#[tokio::test]
async fn says_that_the_model_is_loading_and_when_it_did_not_load() {
    let (go, goes) = channel::<()>();
    let load = move || -> anyhow::Result<Hashed> {
        goes.recv()?;
        anyhow::bail!("no such file")
    };
    let service = Service::start(load).await;
    for answered in [service.get("/healthz").await, service.embed("query", &["x"]).await] {
        assert_eq!((answered.0, code(&answered.1)), (503, "loading"));
    }
    go.send(()).unwrap();
    while !service.log().contains("load.failed error=\"no such file\"") {
        sleep(Duration::from_millis(5)).await;
    }
    let (status, answer) = service.get("/healthz").await;
    assert_eq!((status, code(&answer)), (503, "loading"));
    assert!(answer["error"]["message"].as_str().unwrap().contains("did not load"));
}
