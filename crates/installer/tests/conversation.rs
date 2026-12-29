//! The installer over HTTP, as its page asks it, with a stand-in for Docker's program that speaks as the ready server's
//! does. That a real server comes up from it is tried in a browser (e2e/installer).
#![cfg(unix)]

use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_installer::computer::Computer;
use tilee_installer::page::{Installer, router};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};

const TOKEN: &str = "made-up";

/// Docker's program: `args` beside it says what the server's program was started with.
const DOCKER: &str = r#"#!/bin/sh
cd "$(dirname "$0")"
case "$1 $2" in
  version*) echo 28.5.2 ;;
  info*) echo "Debian GNU/Linux 13 (trixie)" ;;
  context*) echo unix:///run/user/1000/docker.sock ;;
  "image inspect") echo sha256:5 ;;
  run*)
    case "$*" in *"--entrypoint tar"*) printf 'the backup of %s' "$*"; exit 0 ;; esac
    echo "$*" > args
    echo '{"type":"say","text":"Hello"}'
    echo 'a word of Docker'
    echo '{"type":"question","kind":"text","text":"Your name"}'
    read -r name
    echo '{"type":"question","kind":"secret","text":"The key"}'
    read -r key
    printf '%s %s' "$name" "$key" > answers
    echo '{"type":"question","kind":"take","text":"backup-to-take"}'
    read -r file
    echo "{\"type\":\"say\",\"text\":\"It is in $file\"}"
    exit 3 ;;
  *) echo "unknown: $*" >&2; exit 64 ;;
esac
"#;

struct Page {
    address: SocketAddr,
    folder: TempDir,
}

impl Page {
    async fn open() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let docker = folder.path().join("docker");
        std::fs::write(&docker, DOCKER).unwrap();
        std::fs::set_permissions(&docker, std::fs::Permissions::from_mode(0o755)).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let computer = Computer::this(folder.path().to_owned(), Some(docker));
        let installer: Arc<Installer> = Installer::new(computer, folder.path().to_owned(), address, TOKEN.to_owned());
        assert_eq!(installer.address(), format!("http://{address}/#{TOKEN}"));
        tokio::spawn(async move { axum::serve(listener, router(installer)).await });
        Self { address, folder }
    }

    fn there(&self) -> &Path {
        self.folder.path()
    }

    /// The status and the body of one request with these headers.
    async fn ask(&self, first: &str, host: &str, headers: &str, body: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(self.address).await.unwrap();
        let request = format!("{first} HTTP/1.1\r\nHost: {host}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        let (head, body) = answer.split_once("\r\n\r\n").unwrap();
        (head[9..12].parse().unwrap(), body.to_owned())
    }

    async fn call(&self, name: &str, body: Value) -> (u16, String) {
        let headers = format!("Content-Type: application/json\r\nX-Tilee-Token: {TOKEN}\r\n");
        self.ask(&format!("POST /api/{name}"), &self.address.to_string(), &headers, &body.to_string()).await
    }

    /// The round's events up to one that `is` it.
    async fn until(&self, is: impl Fn(&Value) -> bool) -> Vec<Value> {
        for _ in 0..200 {
            let (status, news) = self.call("news", json!({ "round": 0, "seen": 0 })).await;
            assert_eq!(status, 200);
            let events = serde_json::from_str::<Value>(&news).unwrap()["events"].as_array().unwrap().clone();
            if events.iter().any(&is) {
                return events;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("it was never said");
    }
}

#[tokio::test]
async fn only_the_page_that_it_opened_gets_in() {
    let page = Page::open().await;
    let host = page.address.to_string();
    let (status, body) = page.ask("GET /", &host, "", "").await;
    assert_eq!(status, 200);
    assert!(body.contains("page.js") && !body.contains(TOKEN), "the page itself holds no secret");
    let json = "Content-Type: application/json\r\n";
    assert_eq!(page.ask("POST /api/begin", &host, json, r#"{"german":true}"#).await.0, 401);
    assert_eq!(page.ask("POST /api/leaves", &host, "", "guessed").await.0, 401);
    // A site whose name leads to this computer.
    let token = format!("{json}X-Tilee-Token: {TOKEN}\r\n");
    assert_eq!(page.ask("POST /api/begin", "evil.example.org", &token, r#"{"german":true}"#).await.0, 403);
    assert_eq!(page.ask("GET /", "evil.example.org", "", "").await.0, 403);
}

#[tokio::test]
async fn a_whole_conversation() {
    let page = Page::open().await;
    assert_eq!(page.call("begin", json!({ "german": true })).await.0, 204);
    let events = page.until(|event| event["kind"] == "text").await;
    assert_eq!(events[..2], [json!({ "type": "say", "text": "Hello" }), json!({ "type": "output", "text": "a word of Docker" })]);
    let args = std::fs::read_to_string(page.there().join("args")).unwrap();
    assert!(args.starts_with("run --rm --interactive "), "{args}");
    assert!(args.contains("--env TILEE_TALK=1 --env TILEE_LANGUAGE=de ") && args.trim().ends_with(" ghcr.io/andretheile/tilee-server:latest"), "{args}");
    if cfg!(target_os = "linux") {
        assert!(args.contains("--volume /run/user/1000/docker.sock:/var/run/docker.sock "), "{args}");
    }

    assert_eq!(page.call("answer", json!({ "round": 1, "to": 0, "text": "no question" })).await.0, 409);
    assert_eq!(page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await.0, 204);
    page.until(|event| event["kind"] == "secret").await;
    assert_eq!(page.call("answer", json!({ "round": 1, "to": 4, "text": "sk-made-up" })).await.0, 204);

    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(std::fs::read_to_string(page.there().join("answers")).unwrap(), "ann sk-made-up");
    assert!(!json!(events).to_string().contains("sk-made-up"), "a key does not come back");
    assert_eq!(events.last(), Some(&json!({ "type": "end", "code": 3 })));
    // The backup is a file of the person's alone, and the program was told where.
    let file = std::fs::read_dir(page.there().join("Tilee Backups")).unwrap().next().unwrap().unwrap().path();
    assert!(events.contains(&json!({ "type": "say", "text": format!("It is in {}", file.display()) })));
    assert!(std::fs::read_to_string(&file).unwrap().ends_with("-C /tilee/backup-to-take -cf - ."));
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
}
