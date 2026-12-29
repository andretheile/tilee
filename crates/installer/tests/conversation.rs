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
  pull*) if [ -e offline ]; then echo "no such host" >&2; exit 1; fi; echo "$*" >> pulled ;;
  "container ls") if [ -e tilee ]; then echo 7f3a; fi ;;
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
        Self::with(DOCKER, None).await
    }

    /// With these programs in place of Docker's and of `tilee-ai`.
    async fn with(docker: &str, ai: Option<&str>) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let place = |name: &str, program: &str| {
            let file = folder.path().join(name);
            std::fs::write(&file, program).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            file
        };
        let docker = place("docker", docker);
        let ai = ai.map(|program| place("tilee-ai", program));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let computer = Computer::this(folder.path().to_owned(), Some(docker), ai);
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
        panic!("it was never said: {}", self.call("news", json!({ "round": 0, "seen": 0 })).await.1);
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
    assert_eq!(events[..2], [json!({ "type": "step", "text": "Hole die neueste Einrichtung" }), json!({ "type": "done" })]);
    assert_eq!(events[2..4], [json!({ "type": "say", "text": "Hello" }), json!({ "type": "output", "text": "a word of Docker" })]);
    let args = std::fs::read_to_string(page.there().join("args")).unwrap();
    assert!(args.starts_with("run --rm --interactive "), "{args}");
    assert!(args.contains("--env TILEE_TALK=1 --env TILEE_LANGUAGE=de ") && args.trim().ends_with(" ghcr.io/andretheile/tilee-server:latest"), "{args}");
    if cfg!(target_os = "linux") {
        assert!(args.contains("--volume /run/user/1000/docker.sock:/var/run/docker.sock "), "{args}");
    }

    assert_eq!(page.call("answer", json!({ "round": 1, "to": 0, "text": "no question" })).await.0, 409);
    assert_eq!(page.call("answer", json!({ "round": 1, "to": 4, "text": "ann" })).await.0, 204);
    page.until(|event| event["kind"] == "secret").await;
    assert_eq!(page.call("answer", json!({ "round": 1, "to": 6, "text": "sk-made-up" })).await.0, 204);

    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(std::fs::read_to_string(page.there().join("answers")).unwrap(), "ann sk-made-up");
    assert!(!json!(events).to_string().contains("sk-made-up"), "a key does not come back");
    assert_eq!(events.last(), Some(&json!({ "type": "end", "code": 3, "gone": false })));
    // The backup is a file of the person's alone, and the program was told where.
    let file = std::fs::read_dir(page.there().join("Tilee Backups")).unwrap().next().unwrap().unwrap().path();
    assert!(events.contains(&json!({ "type": "say", "text": format!("It is in {}", file.display()) })));
    assert!(std::fs::read_to_string(&file).unwrap().ends_with("-C /tilee/backup-to-take -cf - ."));
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
}

/// The page opens with the menu where there is a Tilee, and its first question changes with the language.
#[tokio::test]
async fn it_knows_whether_there_is_a_tilee_here() {
    let page = Page::with(&setting_up(), None).await;
    let looks = async || serde_json::from_str::<Value>(&page.call("looks", json!({})).await.1).unwrap();
    assert_eq!(looks().await, json!({ "hasTilee": false, "needsDocker": false }));
    std::fs::write(page.there().join("tilee"), "").unwrap();
    assert_eq!(looks().await, json!({ "hasTilee": true, "needsDocker": false }));

    page.call("begin", json!({ "german": false })).await;
    page.until(|event| event["kind"] == "text").await;
    assert!(std::fs::read_to_string(page.there().join("args")).unwrap().contains("--env TILEE_LANGUAGE=en "));
    std::fs::remove_file(page.there().join("args")).unwrap();
    assert_eq!(page.call("back", json!({ "round": 1, "from": 2, "german": true })).await.0, 204);
    page.until(|_| page.there().join("args").exists()).await;
    assert!(std::fs::read_to_string(page.there().join("args")).unwrap().contains("--env TILEE_LANGUAGE=de "));
}

/// The ready server's program with somebody who wants this computer to be the AI, and `tilee-ai` in the middle of it.
const SETS_UP: &str = r#"
    echo "$*" > args
    echo '{"type":"question","kind":"text","text":"Your name"}'
    read -r name || exit 1
    echo '{"type":"question","kind":"ai","text":"choose","version":"0.6.9"}'
    read -r model
    echo '{"type":"question","kind":"yes","text":"Is that right?","default":"y"}'
    read -r right || exit 7
    echo "{\"type\":\"question\",\"kind\":\"ai\",\"text\":\"connect\",\"version\":\"0.6.9\",\"model\":\"$model\",\"code\":\"https://tilee.example.org/computer/s3cret\"}"
    read -r connected
    printf '%s %s %s %s' "$name" "$model" "$right" "$connected" > answers
    exit 0 ;;
"#;

const AI: &str = r#"#!/bin/sh
cd "$(dirname "$0")"
echo "$*" >> ai-args
case "$1" in
  looks) echo '{"card":"NVIDIA GeForce RTX 4090","slow":false,"serves":null,"models":[{"name":"Glimmer-30B","bytes":16312345678},{"name":"Qwen-4B","bytes":2712345678}]}' ;;
  https:*)
    # The program that it leaves behind has what this one had open.
    sleep 30 &
    echo "This computer is now the one of it." ;;
esac
"#;

#[tokio::test]
async fn this_computer_becomes_the_ai_with_the_model_that_was_chosen() {
    let page = Page::with(&setting_up(), Some(AI)).await;
    assert_eq!(page.call("begin", json!({ "german": false })).await.0, 204);
    page.until(|event| event["kind"] == "text").await;
    assert!(std::fs::read_to_string(page.there().join("args")).unwrap().contains("--env TILEE_BRINGS_AI=1 "));
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let events = page.until(|event| event["kind"] == "choose").await;
    let question = events.last().unwrap();
    assert_eq!(question["text"], "Which open model should run on NVIDIA GeForce RTX 4090?");
    let answers = json!(["Glimmer-30B: 16.3 GB to download. Recommended: the best one that fits", "Qwen-4B: 2.7 GB to download", "None: go on without it"]);
    assert_eq!(question["answers"], answers);
    page.call("answer", json!({ "round": 1, "to": events.len() - 1, "text": "2" })).await;
    let events = page.until(|event| event["kind"] == "yes").await;
    page.call("answer", json!({ "round": 1, "to": events.len() - 1, "text": "y" })).await;
    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(std::fs::read_to_string(page.there().join("answers")).unwrap(), "ann Qwen-4B y y");
    let arguments = std::fs::read_to_string(page.there().join("ai-args")).unwrap();
    assert_eq!(arguments, "looks\nhttps://tilee.example.org/computer/s3cret --model Qwen-4B --in-background\n");
    let said = json!(events).to_string();
    assert!(said.contains("It fetches the model (2.7 GB) by itself") && !said.contains("s3cret"), "{said}");
}

/// While the server is set up one question is enough: the model that fits best, or everybody an AI of their own.
#[tokio::test]
async fn it_offers_the_best_model_or_none_at_all() {
    let offers = setting_up().replace(r#""text":"choose""#, r#""text":"offer""#);
    let page = Page::with(&offers, Some(AI)).await;
    page.call("begin", json!({ "german": false })).await;
    page.until(|event| event["kind"] == "text").await;
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let events = page.until(|event| event["kind"] == "choose").await;
    let question = events.last().unwrap();
    assert_eq!((&question["text"], &question["back"]), (&json!("Which AI do people use here?"), &json!(true)));
    let answers: Vec<_> = question["answers"].as_array().unwrap().iter().map(|answer| answer.as_str().unwrap()).collect();
    assert_eq!(answers.len(), 3);
    assert!(answers[0].starts_with("This computer's own (recommended): the open model Glimmer-30B on NVIDIA GeForce RTX 4090, 16.3 GB to download."), "{answers:?}");
    // From there, too, there is a way back to the start.
    std::fs::remove_file(page.there().join("args")).unwrap();
    assert_eq!(page.call("back", json!({ "round": 1, "from": events.len() - 1, "german": false })).await.0, 204);
    page.until(|_| page.there().join("args").exists()).await;
    page.until(|event| event["kind"] == "text").await;
    assert_eq!(page.call("answer", json!({ "round": 2, "to": 0, "text": "ann" })).await.0, 204, "{:?}", page.call("news", json!({ "round": 0, "seen": 0 })).await);
    let events = page.until(|event| event["kind"] == "choose").await;
    page.call("answer", json!({ "round": 2, "to": events.len() - 1, "text": "1" })).await;
    let events = page.until(|event| event["kind"] == "yes").await;
    page.call("answer", json!({ "round": 2, "to": events.len() - 1, "text": "y" })).await;
    page.until(|event| event["type"] == "end").await;
    assert_eq!(std::fs::read_to_string(page.there().join("answers")).unwrap(), "ann Glimmer-30B y y");

    // A part of the processor takes minutes for an answer: nobody is asked.
    let slow = AI.replace(r#""slow":false"#, r#""slow":true"#);
    let page = Page::with(&offers, Some(&slow)).await;
    page.call("begin", json!({ "german": false })).await;
    page.until(|event| event["kind"] == "text").await;
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let events = page.until(|event| event["kind"] == "yes").await;
    assert!(events.iter().all(|event| event["kind"] != "choose"));
}

/// Somebody closed the page and opens the program once more: there is one that goes on, and its page is the one that opens.
#[tokio::test]
async fn opened_twice_it_is_still_the_same() {
    use tokio::io::AsyncBufReadExt as _;
    let home = tempfile::tempdir().unwrap();
    let open = || {
        let mut program = tokio::process::Command::new(env!("CARGO_BIN_EXE_tilee-server"));
        program.arg("--no-browser").env("HOME", home.path()).env_remove("XDG_STATE_HOME").stdout(std::process::Stdio::piped()).kill_on_drop(true);
        program.spawn().unwrap()
    };
    let mut first = open();
    let address = tokio::io::BufReader::new(first.stdout.take().unwrap()).lines().next_line().await.unwrap().unwrap();
    let second = open().wait_with_output().await.unwrap();
    assert!(second.status.success());
    assert_eq!(String::from_utf8(second.stdout).unwrap().trim(), address);
    // Once that one is gone, its address leads nowhere.
    first.kill().await.unwrap();
    let mut third = open();
    let anew = tokio::io::BufReader::new(third.stdout.take().unwrap()).lines().next_line().await.unwrap().unwrap();
    assert_ne!(anew, address);
}

#[tokio::test]
async fn whoever_is_lost_goes_back_to_the_start() {
    let page = Page::with(&setting_up(), Some(AI)).await;
    page.call("begin", json!({ "german": false })).await;
    let events = page.until(|event| event["kind"] == "text").await;
    assert_eq!(events[2]["back"], false, "this is the start");
    assert_eq!(page.call("back", json!({ "round": 1, "from": 2, "german": false })).await.0, 409);
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let events = page.until(|event| event["kind"] == "choose").await;
    page.call("answer", json!({ "round": 1, "to": events.len() - 1, "text": "3" })).await;
    let events = page.until(|event| event["kind"] == "yes").await;
    let last = events.len() - 1;
    assert_eq!(events[last]["back"], true);
    assert_eq!(page.call("back", json!({ "round": 1, "from": last, "german": false })).await.0, 204);
    // The program ends with the question it waited at, and starts anew.
    for _ in 0..200 {
        let (_, news) = page.call("news", json!({ "round": 2, "seen": 0 })).await;
        let news: Value = serde_json::from_str(&news).unwrap();
        if news["round"] == 2 && !news["events"].as_array().unwrap().is_empty() {
            assert_eq!(news["events"].as_array().unwrap().len(), 1, "{news}");
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(!page.there().join("answers").exists());
    assert_eq!(page.call("answer", json!({ "round": 2, "to": 0, "text": "ann" })).await.0, 204);
}

/// Somebody opens the program that they downloaded a year ago.
#[tokio::test]
async fn a_newer_tilee_that_asks_something_unknown_says_what_to_do() {
    let says = r#"
    echo '{"type":"sings","text":"La"}'
    echo '{"type":"question","kind":"draw","text":"Your face"}'
    read -r face || exit 1
    exit 0 ;;
"#;
    let page = Page::with(&speaking(says), None).await;
    page.call("begin", json!({ "german": false })).await;
    let events = page.until(|event| event["type"] == "end").await;
    let [.., said, end] = &events[..] else { panic!("{events:?}") };
    assert!(said["type"] == "stop" && said["text"].as_str().unwrap().contains("Download Tilee Server again"), "{said}");
    assert_eq!(*end, json!({ "type": "end", "code": 1, "gone": false }));
}

/// The ready server's image of an earlier release lies here still: the newest one is fetched, once.
#[tokio::test]
async fn an_older_setup_does_not_go_on() {
    let page = Page::with(&setting_up(), None).await;
    let pulled = || std::fs::read_to_string(page.there().join("pulled")).unwrap_or_default();
    // It would set the earlier release up.
    std::fs::write(page.there().join("offline"), "").unwrap();
    page.call("begin", json!({ "german": false })).await;
    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(events[events.len() - 2], json!({ "type": "stop", "text": "Is this computer connected to the internet?" }));
    assert!(!page.there().join("args").exists());

    // A Tilee that is here is looked after all the same.
    std::fs::write(page.there().join("tilee"), "").unwrap();
    page.call("begin", json!({ "german": false })).await;
    let events = page.until(|event| event["kind"] == "text").await;
    assert_eq!(events[2], json!({ "type": "say", "text": "It cannot be fetched now. The one that is here goes on." }));
    assert_eq!(pulled(), "");

    std::fs::remove_file(page.there().join("offline")).unwrap();
    for (round, from, german) in [(2, 3, true), (3, 2, false)] {
        std::fs::remove_file(page.there().join("args")).unwrap();
        assert_eq!(page.call("back", json!({ "round": round, "from": from, "german": german })).await.0, 204);
        page.until(|_| page.there().join("args").exists()).await;
        page.until(|event| event["kind"] == "text").await;
        assert_eq!(pulled(), "pull --quiet ghcr.io/andretheile/tilee-server:latest\n");
    }
}

fn setting_up() -> String {
    speaking(SETS_UP)
}

/// Docker's program, with this in place of what the server's says and asks.
fn speaking(says: &str) -> String {
    let (before, after) = (DOCKER.find("    echo \"$*\" > args").unwrap(), DOCKER.find("  *) echo \"unknown").unwrap());
    format!("{}{}{}", &DOCKER[..before], says.trim_start_matches('\n'), &DOCKER[after..])
}

/// The model goes when this computer is the AI of the server that is deleted, and the program's own image at the very end,
/// though a container still uses it when it is tried first.
#[tokio::test]
async fn a_tilee_that_is_deleted_leaves_nothing() {
    let ai = r#"#!/bin/sh
cd "$(dirname "$0")"
echo "$*" >> ai-args
if [ "$1" = serves ]; then echo https://tilee.example.org; fi
"#;
    for (server, answer, arguments) in [("https://tilee.example.org", "y", "serves\nremove\n"), ("https://other.example.org", "elsewhere", "serves\n")] {
        let says = format!(
            r#"
    echo '{{"type":"question","kind":"ai","text":"remove","version":"0.6.9","server":"{server}"}}'
    read -r answer
    printf '%s' "$answer" > answers
    echo '{{"type":"gone"}}'
    exit 0 ;;
  "image rm")
    if [ ! -e tried ]; then echo tried > tried; echo "conflict: it is in use" >&2; exit 1; fi
    echo "$3" >> deleted ;;
"#
        );
        let docker = speaking(&says).replace(r#""image inspect") echo sha256:5 ;;"#, r#""image inspect") if grep -qsx "$5" deleted; then exit 1; fi ;;"#);
        let page = Page::with(&docker, Some(ai)).await;
        page.call("begin", json!({ "german": false })).await;
        let events = page.until(|event| event["type"] == "end").await;
        assert_eq!(events.last(), Some(&json!({ "type": "end", "code": 0, "gone": true })), "{events:?}");
        assert_eq!(std::fs::read_to_string(page.there().join("answers")).unwrap(), answer);
        assert_eq!(std::fs::read_to_string(page.there().join("ai-args")).unwrap(), arguments);
        assert_eq!(std::fs::read_to_string(page.there().join("deleted")).unwrap(), "ghcr.io/andretheile/tilee-server:latest\nboard-server:latest\n");
    }
}
