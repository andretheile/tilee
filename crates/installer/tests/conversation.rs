//! The installer over HTTP, as its page asks it, with a stand-in for Docker's program that speaks as the ready server's
//! does. That a real server comes up from it is tried in a browser (e2e/installer).
#![cfg(unix)]

use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_installer::computer::{Computer, System};
use tilee_installer::own_linux::Makings;
use tilee_installer::page::{Installer, router};
use tilee_setup::{Event, Runs, State, Way};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};

const TOKEN: &str = "made-up";
/// What the newest image is called once its checksum is known.
const NEWEST: &str = "ghcr.io/andretheile/tilee-server@sha256:0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b";

/// Docker's program: `args` beside it says what the server's program was started with.
const DOCKER: &str = r#"#!/bin/sh
cd "$(dirname "$0")" || exit
# The newest image's version, and its signature.
case "$*" in
  *org.opencontainers.image.version*) if [ -e version ]; then cat version; else echo 0.6.16; fi; exit ;;
  *cosign*) echo "$*" >> checked; if [ -e unsigned ]; then echo "no matching attestations" >&2; exit 1; fi; exit ;;
  tag*) echo "$2 $3" >> named; exit ;;
esac
case "$1 $2" in
  version*) echo 28.5.2 ;;
  info*) echo "Debian GNU/Linux 13 (trixie)" ;;
  context*) echo unix:///run/user/1000/docker.sock ;;
  "image inspect") echo sha256:5 ;;
  pull*) if [ -e offline ]; then echo "no such host" >&2; exit 1; fi; echo "$*" >> pulled; echo "Digest: sha256:0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b" ;;
  "container ls") if [ -e tilee ]; then echo 7f3a; fi ;;
  run*)
    case "$*" in *"--entrypoint tar"*) printf 'the backup of %s' "$*"; exit 0 ;;
      *" tar -x "*) cat > given; exit 0 ;; esac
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
    for given in "${file##*/}" ../args; do
      echo "{\"type\":\"question\",\"kind\":\"give\",\"text\":\"$given\"}"
      read -r there
      echo "{\"type\":\"say\",\"text\":\"$given: $there\"}"
    done
    exit 3 ;;
  *) echo "unknown: $*" >&2; exit 64 ;;
esac
"#;

/// A program in this folder. Another process writes it: what this one has open for writing, a program that another test
/// starts at that moment holds open too, and until that one runs Linux refuses this file as busy.
fn program(folder: &Path, name: &str, text: &str) -> PathBuf {
    let file = folder.join(name);
    let written = std::process::Command::new("sh").args(["-c", r#"printf %s "$1" > "$0" && chmod 755 "$0""#]).arg(&file).arg(text).status();
    assert!(written.unwrap().success());
    file
}

struct Page {
    address: SocketAddr,
    token: String,
    folder: TempDir,
}

impl Page {
    async fn open() -> Self {
        Self::with(DOCKER, None).await
    }

    /// With these programs in place of Docker's and of `tilee-ai`.
    async fn with(docker: &str, ai: Option<&str>) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let docker = program(folder.path(), "docker", docker);
        let ai = ai.map(|ai| program(folder.path(), "tilee-ai", ai));
        Self::of(Computer::this(folder.path().to_owned(), Some(docker), ai), folder).await
    }

    async fn of(computer: Computer, folder: TempDir) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let installer: Arc<Installer> = Installer::new(computer, folder.path().to_owned(), address, TOKEN.to_owned());
        assert_eq!(installer.address(), format!("http://{address}/#{TOKEN}"));
        tokio::spawn(async move { axum::serve(listener, router(installer)).await });
        Self { address, token: TOKEN.to_owned(), folder }
    }

    /// Of the program itself, with the folder as the person's and Docker's program in it.
    async fn of_program(folder: TempDir, with: impl FnOnce(&mut Command) -> &mut Command) -> (Child, Self) {
        let mut program = Command::new(env!("CARGO_BIN_EXE_tilee-server"));
        program.arg("--no-browser").env("HOME", folder.path()).env_remove("XDG_STATE_HOME").env("TILEE_DOCKER", folder.path().join("docker"));
        let mut program = with(&mut program).stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
        let address = BufReader::new(program.stdout.take().unwrap()).lines().next_line().await.unwrap().unwrap();
        let (address, token) = address.trim_start_matches("http://").split_once("/#").unwrap();
        let page = Self { address: address.parse().unwrap(), token: token.to_owned(), folder };
        (program, page)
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
        let headers = format!("Content-Type: application/json\r\nX-Tilee-Token: {}\r\n", self.token);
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
    assert_eq!(events[..2], [json!({ "type": "step", "text": "Hole die neueste Version der Einrichtung" }), json!({ "type": "done" })]);
    assert_eq!(events[2..4], [json!({ "type": "say", "text": "Hello" }), json!({ "type": "output", "text": "a word of Docker" })]);
    let args = std::fs::read_to_string(page.there().join("args")).unwrap();
    assert!(args.starts_with("run --rm --interactive "), "{args}");
    assert!(args.contains("--env TILEE_TALK=1 --env TILEE_LANGUAGE=de ") && args.trim().ends_with(" tilee-server:checked") && args.contains(" --pull never "), "{args}");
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
    // And it goes back in as it is, but nothing from beside that folder.
    assert_eq!(std::fs::read(page.there().join("given")).unwrap(), std::fs::read(&file).unwrap());
    let name = file.file_name().unwrap().to_str().unwrap();
    for said in [format!("{name}: y"), "../args: ".to_owned()] {
        assert!(events.contains(&json!({ "type": "say", "text": said })), "{events:?}");
    }
}

#[tokio::test]
async fn the_first_question_changes_with_the_language() {
    let page = Page::with(&setting_up(), None).await;
    page.call("begin", json!({ "german": false })).await;
    page.until(|event| event["kind"] == "text").await;
    assert!(std::fs::read_to_string(page.there().join("args")).unwrap().contains("--env TILEE_LANGUAGE=en "));
    std::fs::remove_file(page.there().join("args")).unwrap();
    assert_eq!(page.call("back", json!({ "round": 1, "from": 2, "german": true })).await.0, 204);
    page.until(|_| page.there().join("args").exists()).await;
    assert!(std::fs::read_to_string(page.there().join("args")).unwrap().contains("--env TILEE_LANGUAGE=de "));
}

/// A Tilee that is here, in a stand-in that has how it is in the file `state`.
const LOOKED_AFTER: &str = r#"
    case "$*" in
      *" watch")
        if [ -e old ] && [ ! -e pulled ]; then echo '{"type":"stop","text":"There is no such command."}'; exit 64; fi
        while cat state; do read -r again || exit 0; done ;;
      *"--entrypoint sh"*) echo "== 2026-12-31T09:00:00Z set up"; cat > /dev/null; exit 0 ;;
    esac
    echo "$*" > args
    case "$*" in
      *" stop") sed -i.before 's/"runs":"yes"/"runs":"stopped"/' state ;;
      *" ai ben") echo '{"type":"question","kind":"text","text":"Whose key?"}'; read -r whose || exit 1 ;;
    esac
    exit 0 ;;
  "volume inspect") ;;
  logs*)
    # It has the last line before that moment, too, and the container starts anew.
    case "$*" in *--since*) echo "2026-12-31T10:00:02.5Z two"; echo "2026-12-31T10:00:03.5Z three" ;; *) echo "2026-12-31T10:00:01.5Z one"; echo "2026-12-31T10:00:02.5Z two" >&2 ;; esac ;;
"#;

/// With a Tilee that runs, and these files beside it.
async fn with_a_tilee(files: &[&str]) -> Page {
    let docker = speaking(LOOKED_AFTER).replace("echo sha256:5", "if [ -e pulled ]; then echo sha256:6; else echo sha256:5; fi");
    let page = Page::with(&docker, None).await;
    let state = State { runs: Runs::Yes, logs: vec!["board-hub".to_owned(), "server.log".to_owned()], ..State::default() };
    std::fs::write(page.there().join("state"), format!("{}\n", json!(Event::State { state: Box::new(state) }))).unwrap();
    for file in files.iter().chain([&"tilee"]) {
        std::fs::write(page.there().join(file), "").unwrap();
    }
    page
}

impl Page {
    /// What is known of the server, once it `is` so.
    async fn knows(&self, is: impl Fn(&Value) -> bool) -> Value {
        let mut seen = json!(0);
        let known = async {
            loop {
                let (status, state) = self.call("state", json!({ "seen": seen })).await;
                assert_eq!(status, 200);
                let mut state: Value = serde_json::from_str(&state).unwrap();
                if is(&state["known"]) {
                    return state["known"].take();
                }
                seen = state["number"].take();
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(15), known).await.expect("it is never known")
    }

    async fn begin(&self, does: &str, with: &[&str]) -> u16 {
        self.call("begin", json!({ "german": false, "does": does, "with": with })).await.0
    }

    fn args(&self) -> String {
        std::fs::read_to_string(self.there().join("args")).unwrap_or_default()
    }
}

#[tokio::test]
async fn it_shows_how_the_server_is_and_what_became_of_it() {
    let page = Page::with(&setting_up(), None).await;
    let nothing = json!({ "docker": "ready", "hasTilee": false, "state": null, "cannotSay": false });
    assert_eq!(page.knows(|known| known["docker"] == "ready").await, nothing);

    let page = with_a_tilee(&[]).await;
    let known = page.knows(|known| known["state"]["runs"] == "yes").await;
    assert_eq!((&known["hasTilee"], &known["cannotSay"]), (&json!(true), &json!(false)));
    assert_eq!(page.begin("stop", &[]).await, 204);
    page.until(|event| event["type"] == "end").await;
    assert!(page.args().contains(" --env TILEE_TALK=1 ") && page.args().ends_with(" tilee-server:checked stop\n"), "{}", page.args());
    page.knows(|known| known["state"]["runs"] == "stopped").await;
}

/// The router gave this computer another address since: then nobody finds Tilee at home, and one button puts that right.
#[tokio::test]
async fn it_sees_that_this_computer_has_another_address_at_home() {
    let page = with_a_tilee(&[]).await;
    // It looks anew after everything that is done, and by itself only now and then.
    let at = async |way: Way, url: &str| {
        let state = State { way, url: url.to_owned(), runs: Runs::Yes, ..State::default() };
        std::fs::write(page.there().join("state"), format!("{}\n", json!(Event::State { state: Box::new(state) }))).unwrap();
        assert_eq!(page.begin("check", &[]).await, 204);
        page.until(|event| event["type"] == "end").await;
        page.knows(|known| known["state"]["url"] == url).await;
        serde_json::from_str::<Value>(&page.call("state", json!({ "seen": 0 })).await.1).unwrap()["newAddress"].take()
    };
    assert_eq!(at(Way::Home, "http://10.255.254.253:4400").await, json!(tilee_installer::computer::address_at_home()));
    assert_eq!(page.begin("address", &[]).await, 204);
    page.until(|event| event["type"] == "end").await;
    assert!(page.args().ends_with(" tilee-server:checked address\n"), "{}", page.args());
    assert_eq!(at(Way::HomeEncrypted, "http://10.255.254.251").await, json!(tilee_installer::computer::address_at_home()));
    assert_eq!(at(Way::Tailscale, "http://10.255.254.252:4400").await, Value::Null);
}

/// The page has the server's program do some things, and is no way to all of it.
#[tokio::test]
async fn it_does_what_the_tabs_offer_and_nothing_else() {
    let page = with_a_tilee(&[]).await;
    for (does, with) in [("sh", &[][..]), ("watch", &[]), ("stop", &["now"]), ("set", &[]), ("set", &["NAME=a\nADMINS=eve"]), ("password", &["ben", "eve"])] {
        assert_eq!(page.begin(does, with).await, 400, "{does} {with:?}");
    }
    assert_eq!(page.args(), "");
    assert_eq!(page.begin("set", &["NAME=Our Tilee", "PASSKEYS=off"]).await, 204);
    page.until(|event| event["type"] == "end").await;
    assert!(page.args().ends_with(" set NAME=Our Tilee PASSKEYS=off\n"), "{}", page.args());

    // One at a time; and whoever does not want it after all leaves it.
    assert_eq!(page.begin("ai", &["ben"]).await, 204);
    let events = page.until(|event| event["type"] == "question").await;
    assert_eq!(page.begin("stop", &[]).await, 409);
    assert_eq!(page.call("back", json!({ "round": 2, "from": events.len() - 1, "german": false, "leaves": true })).await.0, 204);
    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(events.last().unwrap()["left"], true);
    assert_eq!(page.begin("stop", &[]).await, 204);
}

/// Only Docker Desktop has a window to keep closed; what else there is starts as it did, and is left alone.
#[tokio::test]
async fn docker_goes_to_the_background_where_it_is_docker_desktop() {
    let page = Page::open().await;
    let (_, state) = page.call("state", json!({ "seen": 0 })).await;
    let state: Value = serde_json::from_str(&state).unwrap();
    assert_eq!((&state["desktop"], &state["dockerStarts"]), (&Value::Null, &json!(cfg!(target_os = "linux"))));
    assert_eq!(page.begin("docker", &["background"]).await, 204);
    let events = page.until(|event| event["type"] == "failed" || event["type"] == "done").await;
    assert_eq!(events[0], json!({ "type": "step", "text": "Setting Docker to start in the background" }));
    if cfg!(target_os = "macos") {
        let (_, state) = page.call("state", json!({ "seen": 0 })).await;
        assert_eq!(serde_json::from_str::<Value>(&state).unwrap()["desktop"], json!({ "byItself": true, "withWindow": false }));
    } else {
        assert_eq!(events[1]["type"], "failed", "{events:?}");
    }
}

/// The setup that is here is of a release that could not say how the server is, and there is no newer one to be had.
#[tokio::test]
async fn an_older_setup_has_its_menu_until_the_newest_one_is_there() {
    let page = with_a_tilee(&["old", "offline"]).await;
    let known = page.knows(|known| known["cannotSay"] == true).await;
    assert_eq!((&known["hasTilee"], &known["state"]), (&json!(true), &json!(null)));
    std::fs::remove_file(page.there().join("offline")).unwrap();
    assert_eq!(page.begin("", &[]).await, 204);
    let known = page.knows(|known| known["state"]["runs"] == "yes").await;
    assert_eq!(known["cannotSay"], false);

    // One that is gone has nothing left that could not say how it is.
    let page = with_a_tilee(&["old", "offline"]).await;
    page.knows(|known| known["cannotSay"] == true).await;
    std::fs::remove_file(page.there().join("tilee")).unwrap();
    assert_eq!(page.begin("", &[]).await, 204);
    let known = page.knows(|known| known["hasTilee"] == false).await;
    assert_eq!((&known["cannotSay"], &known["state"]), (&json!(false), &json!(null)));
}

#[tokio::test]
async fn it_reads_the_logs_and_lists_the_backups() {
    let page = with_a_tilee(&[]).await;
    let reads = async |of: &str, run: &Value, seen: &Value| {
        let (status, log) = page.call("logs", json!({ "of": of, "run": run, "seen": seen })).await;
        (status, serde_json::from_str::<Value>(&log).unwrap_or_default())
    };
    page.knows(|known| known["state"]["runs"] == "yes").await;
    assert_eq!(reads("somebody-elses", &json!(0), &json!(0)).await.0, 404);
    let (mut log, mut lines) = (json!({ "run": 0, "seen": 0 }), Vec::new());
    while lines.len() < 3 {
        let (status, new) = reads("board-hub", &log["run"], &log["seen"]).await;
        assert_eq!(status, 200);
        lines.extend(new["lines"].as_array().unwrap().clone());
        log = new;
    }
    // What came on the two ways may come in either order.
    assert_eq!(lines[2], "2026-12-31T10:00:03.5Z three", "{lines:?}");
    let mut lines = Vec::new();
    while lines.is_empty() {
        let (_, new) = reads("server.log", &log["run"], &log["seen"]).await;
        lines.extend(new["lines"].as_array().unwrap().clone());
        log = new;
    }
    assert_eq!(lines, ["== 2026-12-31T09:00:00Z set up"]);

    let folder = page.there().join("Tilee Backups");
    let listed = async || serde_json::from_str::<Value>(&page.call("backups", json!({})).await.1).unwrap();
    assert_eq!(listed().await, json!({ "folder": folder.display().to_string(), "files": [] }));
    std::fs::create_dir(&folder).unwrap();
    for (name, day) in [("Tilee 2026-12-30.tar", 1), ("Tilee 2026-12-31.tar", 2), ("notes.txt", 3)] {
        let file = std::fs::File::create(folder.join(name)).unwrap();
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(day * 86400)).unwrap();
    }
    let files = json!([{ "name": "Tilee 2026-12-31.tar", "size": 0, "at": "1970-01-03T00:00:00Z" }, { "name": "Tilee 2026-12-30.tar", "size": 0, "at": "1970-01-02T00:00:00Z" }]);
    assert_eq!(listed().await["files"], files);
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
cd "$(dirname "$0")" || exit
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
    assert!(said.contains("It downloads the model (2.7 GB) by itself") && !said.contains("s3cret"), "{said}");
}

/// The first time, a program has to be fetched before anybody knows the graphics card. Nobody sits before a wheel then.
#[tokio::test]
async fn whoever_waits_for_the_graphics_card_sees_what_goes_on() {
    let fetches = r#"looks) echo '{"does":"fetches","bytes":12400000,"of":29542080}'; until [ -e fetched ]; do sleep 0.1; done; echo '{"does":"asks"}'; printf '{"does":'; until [ -e asked ]; do sleep 0.1; done; echo '"sings"}'; echo '{"card""#;
    let page = Page::with(&setting_up(), Some(&AI.replace(r#"looks) echo '{"card""#, fetches))).await;
    page.call("begin", json!({ "german": true })).await;
    page.until(|event| event["kind"] == "text").await;
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let sees = async |text: &str| _ = page.until(|event| event["type"] == "progress" && event["text"] == text).await;
    sees("Hole das Programm dafür: 12 von 29 MB").await;
    std::fs::write(page.there().join("fetched"), "").unwrap();
    sees("Suche eine Grafikkarte").await;
    std::fs::write(page.there().join("asked"), "").unwrap();
    page.until(|event| event["kind"] == "choose").await;
}

/// Linux: Docker runs, and this person may not use it. `pkexec` looks for a program where that person does, and Debian has
/// those of an administrator elsewhere.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn somebody_is_allowed_to_use_docker() {
    const PKEXEC: &str = r#"#!/bin/sh
command -v "$1" > /dev/null || { echo "Cannot run program $1: No such file or directory" >&2; exit 127; }
echo "$*" > "$(dirname "$0")/allowed"
"#;
    let docker = DOCKER.replace("  version*) echo 28.5.2 ;;", "  version*) if [ -e allowed ]; then echo 28.5.2; else echo 'permission denied' >&2; exit 1; fi ;;");
    let folder = tempfile::tempdir().unwrap();
    for (name, text) in [("docker", &*docker), ("asks", PKEXEC)] {
        program(folder.path(), name, text);
    }
    // What the programs here need, and nothing else that this computer may have.
    for name in ["sh", "dirname", "id", "uname", "cat"] {
        let place = ["/usr/bin", "/bin"].map(|place| Path::new(place).join(name)).into_iter().find(|place| place.exists()).unwrap();
        std::os::unix::fs::symlink(place, folder.path().join(name)).unwrap();
    }
    let path = folder.path().to_owned();
    let (_program, page) = Page::of_program(folder, |program| program.env("PATH", path)).await;
    let allows = async |round: u32| {
        page.call("begin", json!({ "german": false })).await;
        let events = page.until(|event| event["kind"] == "choose").await;
        assert_eq!(events.last().unwrap()["text"], "Allow it?");
        page.call("answer", json!({ "round": round, "to": events.len() - 1, "text": "1" })).await;
    };
    allows(1).await;
    let events = page.until(|event| event["type"] == "end").await;
    let why = events[events.len() - 2]["text"].as_str().unwrap();
    assert!(why.contains("“sudo apt install pkexec”"), "{why}");

    std::fs::rename(page.there().join("asks"), page.there().join("pkexec")).unwrap();
    allows(2).await;
    page.until(|event| event["text"] == "Hello").await;
    let asked = std::fs::read_to_string(page.there().join("allowed")).unwrap();
    assert!(asked.starts_with("/usr/sbin/usermod --append --groups docker "), "{asked}");
}

/// Without a connection only what is here can answer, and whoever has nothing here hears that before anything ends.
#[tokio::test]
async fn without_a_connection_only_a_model_that_is_here_is_offered() {
    let offline = AI.replace(r#""serves":null"#, r#""serves":"https://tilee.example.org","offline":true"#);
    let chooses = async |ai: &str| {
        let page = Page::with(&setting_up(), Some(ai)).await;
        page.call("begin", json!({ "german": false })).await;
        page.until(|event| event["kind"] == "text").await;
        page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
        let events = page.until(|event| event["kind"] == "choose" || event["kind"] == "yes").await;
        (page, events)
    };
    let (_page, events) = chooses(&offline).await;
    let says = "A new model has to be downloaded, and there is no internet connection right now. Nothing was changed.";
    assert_eq!(events[events.len() - 2], json!({ "type": "say", "text": says }));

    let (page, events) = chooses(&offline.replace(r#""bytes":2712345678"#, r#""bytes":2712345678,"here":true"#)).await;
    assert_eq!(events.last().unwrap()["answers"], json!(["Qwen-4B: already on this computer", "None: go on without it"]));
    page.call("answer", json!({ "round": 1, "to": events.len() - 1, "text": "1" })).await;
    let events = page.until(|event| event["kind"] == "yes").await;
    page.call("answer", json!({ "round": 1, "to": events.len() - 1, "text": "y" })).await;
    let said = json!(page.until(|event| event["type"] == "end").await).to_string();
    assert!(said.contains("It can answer once the model is loaded") && !said.contains("It downloads"), "{said}");
}

/// `tilee-ai` is fetched once for each version of the server. Without a connection the one from before does.
#[tokio::test]
async fn the_program_of_the_ai_stays_here() {
    let curl = r#"#!/bin/sh
here="$(dirname "$0")"
if [ -e "$here/unplugged" ]; then echo "curl: (6) Could not resolve host: github.com" >&2; exit 6; fi
while [ "$1" != --output ]; do shift; done
echo "$3" >> "$here/curled"
cp "$here/brings" "$2"
"#;
    // The server was updated meanwhile.
    let docker = setting_up().replace(r#""version":"0.6.9"}'"#, r#""version":"'"$(cat server)"'"}'"#);
    let folder = tempfile::tempdir().unwrap();
    for (name, text) in [("curl", curl), ("docker", &docker), ("brings", AI)] {
        program(folder.path(), name, text);
    }
    let computer = Computer::this(folder.path().to_owned(), None, None);
    let Some(name) = computer.ai() else { return };
    let path = format!("{}:{}", folder.path().display(), std::env::var("PATH").unwrap());
    let (_program, page) = Page::of_program(folder, |program| program.env("PATH", path)).await;
    let place = |file: &str, text: &str| std::fs::write(page.there().join(file), text).unwrap();
    place("server", "0.6.9");
    let mut round = 0;
    let mut offers = async || {
        round += 1;
        assert_eq!(page.begin("", &[]).await, 204);
        let events = page.until(|event| event["kind"] == "text").await;
        page.call("answer", json!({ "round": round, "to": events.len() - 1, "text": "ann" })).await;
        let events = page.until(|event| event["kind"] == "choose" || event["kind"] == "yes").await;
        page.call("back", json!({ "round": round, "from": events.len() - 1, "german": false, "leaves": true })).await;
        page.until(|event| event["type"] == "end").await;
        events
    };
    place("unplugged", "");
    let events = offers().await;
    let failed = json!({ "type": "failed", "text": "This needs the internet, and there is no connection right now." });
    assert_eq!(events[events.len() - 2], failed, "{events:?}");

    std::fs::remove_file(page.there().join("unplugged")).unwrap();
    assert_eq!(offers().await.last().unwrap()["kind"], "choose");
    place("unplugged", "");
    assert_eq!(offers().await.last().unwrap()["kind"], "choose");
    place("server", "0.7.0");
    assert_eq!(offers().await.last().unwrap()["kind"], "choose");
    std::fs::remove_file(page.there().join("unplugged")).unwrap();
    offers().await;
    offers().await;
    let curled = std::fs::read_to_string(page.there().join("curled")).unwrap();
    let releases = "https://github.com/andretheile/tilee/releases/download";
    assert_eq!(curled, format!("{releases}/v0.6.9/{name}\n{releases}/v0.7.0/{name}\n"));
    let kept: Vec<_> = std::fs::read_dir(computer.running().with_file_name("ai")).unwrap().map(|version| version.unwrap().file_name()).collect();
    assert_eq!(kept, ["0.7.0"]);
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
    assert_eq!((&question["text"], &question["back"]), (&json!("Which AI should people use here?"), &json!(true)));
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

    // In the plain chat alone nobody can have an AI of their own, so the other answer is another one for everybody.
    let chat = offers.replace(r#""text":"offer""#, r#""text":"offer","of":"chat""#);
    let page = Page::with(&chat, Some(AI)).await;
    page.call("begin", json!({ "german": false })).await;
    page.until(|event| event["kind"] == "text").await;
    page.call("answer", json!({ "round": 1, "to": 2, "text": "ann" })).await;
    let events = page.until(|event| event["kind"] == "choose").await;
    let other = events.last().unwrap()["answers"][1].as_str().unwrap();
    assert!(other.starts_with("Another one: you choose it later on the page"), "{other}");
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

    // A Tilee that is here is looked after all the same. This one lacks what came since, so a newer one is tried for.
    std::fs::write(page.there().join("tilee"), "").unwrap();
    std::fs::write(page.there().join("version"), "sha-0a1b0a1b0a1b").unwrap();
    page.call("begin", json!({ "german": false })).await;
    let events = page.until(|event| event["kind"] == "text").await;
    assert_eq!(events[2], json!({ "type": "say", "text": "It can't be downloaded right now. The version that is already here is used." }));
    assert_eq!(pulled(), "");

    for file in ["version", "tilee", "offline"] {
        std::fs::remove_file(page.there().join(file)).unwrap();
    }
    for (round, from, german) in [(2, 3, true), (3, 2, false)] {
        std::fs::remove_file(page.there().join("args")).unwrap();
        assert_eq!(page.call("back", json!({ "round": round, "from": from, "german": german })).await.0, 204);
        page.until(|_| page.there().join("args").exists()).await;
        page.until(|event| event["kind"] == "text").await;
        assert_eq!(pulled(), format!("pull ghcr.io/andretheile/tilee-server:latest\npull --quiet {NEWEST}\n"));
    }
}

/// A computer without a connection, whose Docker finds that out after a while: what somebody does there goes on all the same.
#[tokio::test]
async fn nobody_waits_for_a_newer_setup_without_a_connection() {
    let slow = setting_up().replace("if [ -e offline ]; then", "if [ -e offline ]; then echo >> tried; if [ -e slow ]; then sleep 20; fi;");
    let page = Page::with(&slow, None).await;
    for file in ["offline", "slow", "tilee"] {
        std::fs::write(page.there().join(file), "").unwrap();
    }
    let used = json!({ "type": "say", "text": "It can't be downloaded right now. The version that is already here is used." });
    let begun = std::time::Instant::now();
    assert_eq!(page.begin("", &[]).await, 204);
    let mut events = Vec::new();
    while !events.iter().any(|event: &Value| event["kind"] == "text") {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        events = page.until(|_| true).await;
    }
    assert!(events.contains(&used) && begun.elapsed().as_secs() < 15, "{events:?}");

    // Once that is known it is not even tried, unless the newest one is what somebody wants.
    std::fs::remove_file(page.there().join("slow")).unwrap();
    let tried = || std::fs::read(page.there().join("tried")).unwrap().len();
    let (mut round, mut from) = (1, events.len() - 1);
    let mut again = async |does: &str| {
        assert_eq!(page.call("back", json!({ "round": round, "from": from, "german": false, "leaves": true })).await.0, 204);
        page.until(|event| event["type"] == "end").await;
        assert_eq!(page.begin(does, &[]).await, 204);
        let events = page.until(|event| event["kind"] == "text").await;
        (round, from) = (round + 1, events.len() - 1);
        events
    };
    assert!(again("update").await.contains(&used));
    let before = tried();
    assert_eq!(again("check").await[0]["kind"], "text");
    assert_eq!(tried(), before);
    assert!(again("update").await.contains(&used));
    assert_eq!(tried(), before + 1);
}

/// What is started gets Docker, and with it the computer: so it has to be what a release's own workflow signed.
#[tokio::test]
async fn a_setup_without_a_good_signature_is_not_started() {
    let page = Page::with(&setting_up(), None).await;
    let has = |file: &str| page.there().join(file).exists();
    let says = async |files: &[(&str, &str)]| {
        for (file, text) in files {
            std::fs::write(page.there().join(file), text).unwrap();
        }
        page.call("begin", json!({ "german": false })).await;
        let events = page.until(|event| event["type"] == "end" || event["kind"] == "text").await;
        files.iter().for_each(|(file, _)| std::fs::remove_file(page.there().join(file)).unwrap());
        events
    };
    let refused = json!({ "type": "stop", "text": "The signature of the setup is wrong or couldn't be checked, so it wasn't started." });
    for (file, text, why) in [
        ("unsigned", "", "no good signature: no matching attestations"),
        ("version", "sha-0a1b0a1b0a1b", "does not name its version"),
        ("version", "", "does not name its version"),
    ] {
        let events = says(&[(file, text)]).await;
        let failed = events[events.len() - 3]["text"].as_str().unwrap();
        assert!(events[events.len() - 2] == refused && failed.contains(why), "{events:?}");
        assert!(!has("args") && !has("named"), "{file}");
    }
    // The one from before looks after a Tilee that is here.
    let events = says(&[("unsigned", ""), ("tilee", "")]).await;
    assert_eq!(events[2], json!({ "type": "say", "text": "Its signature is wrong or couldn't be checked. The version that is already here is used." }));
    assert!(has("args") && !has("named"));

    std::fs::remove_file(page.there().join("checked")).unwrap();
    std::fs::remove_file(page.there().join("args")).unwrap();
    assert_eq!(page.call("back", json!({ "round": 4, "from": 3, "german": true })).await.0, 204);
    page.until(|_| has("args")).await;
    let read = |file: &str| std::fs::read_to_string(page.there().join(file)).unwrap();
    assert_eq!(read("named"), format!("{NEWEST} tilee-server:checked\n"));
    let checked = read("checked");
    assert!(checked.starts_with("run --rm --read-only ") && checked.contains(" --cap-drop ALL ") && !checked.contains("docker.sock"), "{checked}");
    let signer = "--certificate-identity https://github.com/andretheile/tilee/.github/workflows/release.yml@refs/tags/v0.6.16";
    assert!(checked.ends_with(&format!(" {signer} {NEWEST}\n")), "{checked}");
}

/// Docker may be starting for the first time then, and each question takes more of a small computer.
#[tokio::test]
async fn docker_is_left_alone_while_the_first_setting_up_goes_on() {
    let page = Page::with(&setting_up().replace("version*)", "version*) echo >> looked;"), None).await;
    page.knows(|known| known["docker"] == "ready").await;
    assert_eq!(page.begin("", &[]).await, 204);
    page.until(|event| event["type"] == "question").await;
    let looked = || std::fs::read(page.there().join("looked")).unwrap().len();
    // One look may have begun before that.
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let before = looked();
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(looked(), before);
}

/// An image of one's own is not here yet, cannot be fetched, and is put here by hand meanwhile: it is taken as it is.
#[tokio::test]
async fn an_image_of_ones_own_is_never_fetched_once_it_is_here() {
    let docker = setting_up().replace(r#""image inspect") echo sha256:5 ;;"#, r#""image inspect") if [ -e loaded ]; then echo sha256:5; else exit 1; fi ;;"#);
    let folder = tempfile::tempdir().unwrap();
    program(folder.path(), "docker", &docker);
    std::fs::write(folder.path().join("offline"), "").unwrap();
    let (_program, page) = Page::of_program(folder, |program| program.env("TILEE_SERVER_IMAGE", "my-own:latest")).await;

    assert_eq!(page.begin("", &[]).await, 204);
    let events = page.until(|event| event["type"] == "end").await;
    assert_eq!(events[events.len() - 2], json!({ "type": "stop", "text": "Is this computer connected to the internet?" }));
    std::fs::write(page.there().join("loaded"), "").unwrap();
    assert_eq!(page.begin("", &[]).await, 204);
    let events = page.until(|event| event["kind"] == "text" || event["type"] == "end").await;
    assert_eq!(events[0]["kind"], "text", "{events:?}");
    assert!(page.args().contains(" my-own:latest"), "{}", page.args());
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
cd "$(dirname "$0")" || exit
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
        assert_eq!(std::fs::read_to_string(page.there().join("deleted")).unwrap(), "tilee-server:checked\nghcr.io/andretheile/tilee-server:latest\nboard-server:latest\n");
    }
}

// ---- On Windows, where a small Linux of Tilee's own takes the place of Docker Desktop

/// The Docker of either: what is in it lies in the folder `has` beside it, and `calls` has each call.
const ONE_OF_TWO: &str = r#"#!/bin/sh
cd "$(dirname "$0")" || exit
echo "$*" >> calls
says() { echo "{\"type\":\"$1\",\"kind\":\"$2\",\"text\":\"$3\"}"; read -r answer || exit 1; echo "$2 $answer" >> calls; }
case "$1 $2" in
  version*) if [ -e rests ]; then exit 1; fi; echo 29.10.2; exit ;;
  context*) echo unix:///var/run/docker.sock; exit ;;
  "image inspect") case "$*" in *image.version*) echo 99.0.0 ;; *) [ -e has/image ] && echo sha256:5 ;; esac; exit ;;
  pull*) touch has/image; echo "Digest: sha256:0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b0a1b"; exit ;;
  "image rm") rm -f has/image; exit ;;
  tag*) exit ;;
  "image save") printf 'the programs'; exit ;;
  "image load") cat > has/image; exit ;;
  "container ls") if [ -e has/tilee ]; then echo 7f3a; fi; exit ;;
  "volume ls") if [ -e has/tilee ]; then echo tilee; fi; exit ;;
  "volume inspect") echo board.workspace=ann; echo board.provisioned=main; echo; exit ;;
  "volume create") exit ;;
esac
case "$*" in
  *cosign*) ;;
  *"--entrypoint tar"*" -c "*) printf 'what is in %s' "$(echo "$*" | sed 's/.*source=\([a-z-]*\).*/\1/')" ;;
  *"--entrypoint tar"*" -x "*) cat > "has/$(echo "$*" | sed 's/.*source=\([a-z-]*\).*/\1/')" ;;
  *" watch") echo "{\"type\":\"state\",\"state\":{\"runs\":\"yes\",\"url\":\"$(basename "$PWD")\"}}"; while read -r again; do :; done ;;
  *" move") says question bring "board-hub:latest"; says question carry "board-ws-ann-db tilee"; [ "$answer" = y ] ;;
  *" renew") says question bring "board-hub:latest caddy:2 tailscale:1@sha256:72c1"; [ "$answer" = y ] ;;
  *" arrive") if [ -e fails ]; then echo '{"type":"stop","text":"It does not start."}'; exit 1; fi; says question open "$(cat ports)" ;;
  *" start") [ ! -e stays-away ] ;;
  *" left") rm has/tilee ;;
  *" remove") rm has/tilee; echo '{"type":"gone"}' ;;
  *TILEE_OWN_LINUX=1*) says question open "$(cat ports)"; if [ "$answer" = y ]; then : > has/tilee; fi ;;
esac
"#;

/// Of `wsl.exe`: the small Linux is a folder, with that Docker in it. The system that is to take its place is the folder `next`, and
/// `before` has what was in the one before the change.
const WSL: &str = r#"#!/bin/sh
cd "$(dirname "$0")" || exit
echo "$*" >> calls
case "$1" in
  --list) if [ -e linux ]; then echo Tilee; fi ;;
  --import) mkdir -p linux/has; cp docker linux/docker; touch linux/rests "$3/ext4.vhdx"; cp ports linux/ports; if [ -e fails ]; then touch linux/fails; fi ;;
  --unregister) rm -r linux ;;
  --terminate) touch linux/rests ;;
  -d)
    shift 5
    if [ -e of-before ]; then
      case "$*" in
        "/bin/cat "*) cat of-before; exit ;;
        /bin/sh*) cat > /dev/null; rm of-before; exit ;;
        *) exit ;;
      esac
    fi
    case "$*" in
      *"/tilee-docker in one docker "*) shift 4; exec linux/docker "$@" ;;
      *"/tilee-docker in other docker "*) shift 4; exec next/docker "$@" ;;
      *"/tilee-docker now") rm linux/rests ;;
      *"/tilee-docker makes other") [ ! -e unmade ] && mkdir -p next/has && cp docker ports next ;;
      *"/tilee-docker changes") mkdir before; mv linux/has/image before; mv next/has/image linux/has; if [ -e fails-next ]; then touch linux/fails; fi ;;
      *"/tilee-docker back") if [ -e before ]; then mv before/image linux/has; rm -f linux/fails; fi ;;
      *"/tilee-docker stays") rm -rf next before ;;
      /bin/sh*) cat > /dev/null ;;
    esac ;;
esac
"#;

/// A computer with Windows, and in Docker Desktop what these files say.
async fn on_windows(files: &[&str]) -> Page {
    let folder = tempfile::tempdir().unwrap();
    let place = |name: &str, text: &str| program(folder.path(), name, text);
    std::fs::create_dir(folder.path().join("has")).unwrap();
    for file in files {
        std::fs::write(folder.path().join(file), "").unwrap();
    }
    // Some that nobody has.
    let free: Vec<_> = (0..2).map(|_| std::net::TcpListener::bind("0.0.0.0:0").unwrap()).collect();
    std::fs::write(folder.path().join("ports"), free.iter().map(|one| one.local_addr().unwrap().port().to_string()).collect::<Vec<_>>().join(" ")).unwrap();
    let mut computer = Computer::this(folder.path().to_owned(), Some(place("docker", ONE_OF_TWO)), None);
    let administrator = "#!/bin/sh\ncd \"$(dirname \"$0\")\" || exit\necho \"administrator $*\" >> calls\n[ ! -e refused ] && touch task\n";
    computer.makings = Some(Makings {
        wsl: place("wsl", WSL),
        tasks: place("tasks", "#!/bin/sh\ncd \"$(dirname \"$0\")\" || exit\necho \"task $*\" >> calls\ncase $1 in /query) [ -e task ] ;; /delete) rm task ;; *) exit 1 ;; esac\n"),
        registry: place("registry", "#!/bin/sh\n"),
        powershell: place("powershell", administrator),
        root: Some(place("root", "a small Linux")),
    });
    Page::of(computer, folder).await
}

impl Page {
    /// The round's words once it has ended, with the first answer to each question.
    async fn ends(&self) -> (Value, Vec<String>) {
        let mut answered = 0;
        loop {
            let events = self.until(|event| event["type"] == "end" || event["type"] == "question").await;
            if let Some(end) = events.iter().find(|event| event["type"] == "end") {
                return (end["code"].clone(), events.iter().filter_map(|event| event["text"].as_str().map(str::to_owned)).collect());
            }
            let open = events.iter().rposition(|event| event["type"] == "question").unwrap();
            if open >= answered {
                let round: Value = serde_json::from_str(&self.call("news", json!({ "round": 0, "seen": 0 })).await.1).unwrap();
                self.call("answer", json!({ "round": round["round"], "to": open, "text": "1" })).await;
                answered = open + 1;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    }

    async fn about(&self) -> Value {
        serde_json::from_str(&self.call("state", json!({ "seen": 0 })).await.1).unwrap()
    }

    fn calls(&self, of: &str) -> String {
        std::fs::read_to_string(self.there().join(of).join("calls")).unwrap_or_default()
    }

    /// What is in the small Linux under this name.
    fn arrived(&self, name: &str) -> String {
        std::fs::read_to_string(self.there().join("linux/has").join(name)).unwrap_or_default()
    }
}

#[tokio::test]
async fn a_new_one_gets_a_small_linux_beside_docker_desktop() {
    let page = on_windows(&[]).await;
    assert_eq!((&page.about().await["canLeaveDesktop"], &page.about().await["hasLeftOne"]), (&json!(true), &json!(false)));
    assert_eq!(page.begin("", &[]).await, 204);
    let (code, words) = page.ends().await;
    assert_eq!(code, 0, "{words:?}");
    assert!(words[0].starts_with("Tilee gets its own small Linux on this computer"), "{words:?}");
    let steps = ["Downloading the small Linux and Docker", "Starting Docker", "Downloading the newest version of the setup"];
    assert_eq!(words.iter().filter(|word| steps.contains(&&***word)).count(), 3, "{words:?}");
    // Nothing was done in Docker Desktop, and the program knows where its Docker is.
    assert!(!page.calls("").contains("\nrun "), "{}", page.calls(""));
    assert!(page.calls("linux").contains(" --env TILEE_OWN_LINUX=1 "), "{}", page.calls("linux"));
    // An administrator was asked for the task, and for the ports that the server wants to have open.
    let ports = std::fs::read_to_string(page.there().join("ports")).unwrap().replace(' ', ",");
    let asked: Vec<_> = page.calls("").lines().filter(|call| call.starts_with("administrator")).map(str::to_owned).collect();
    assert!(asked.len() == 2 && asked[0].contains("/usr/local/bin/tilee-docker") && asked[1].contains(&format!("'\"ports:\"','\"ports:{ports}\"','\"yes\"'")), "{asked:?}");
    page.knows(|known| known["state"]["runs"] == "yes").await;
    let about = page.about().await;
    assert_eq!((&about["canLeaveDesktop"], &about["dockerStarts"], &about["desktop"]), (&json!(false), &json!(true), &Value::Null));

    // The same ports once more need nobody's leave; and with the Tilee its Linux goes, the task and the ports.
    assert_eq!(page.begin("setup", &[]).await, 204);
    assert_eq!(page.ends().await.0, 0);
    assert_eq!(page.calls("").matches("administrator").count(), 2);
    assert_eq!(page.begin("remove", &[]).await, 204);
    page.ends().await;
    assert!(!page.there().join("linux").exists() && !page.there().join("task").exists());
    assert!(page.calls("").contains(&format!("'\"ports:{ports}\"','\"ports:\"'")), "{}", page.calls(""));
    assert_eq!(page.about().await["canLeaveDesktop"], true);
}

/// Whoever does not try the small Linux is offered Docker Desktop, as on a Mac.
#[tokio::test]
async fn without_a_small_linux_windows_has_docker_desktop_installed() {
    let folder = tempfile::tempdir().unwrap();
    let mut computer = Computer::this(folder.path().to_owned(), None, None);
    (computer.system, computer.makings) = (System::Windows, None);
    let page = Page::of(computer, folder).await;
    assert_eq!(page.about().await["canLeaveDesktop"], false);
    assert_eq!(page.begin("", &[]).await, 204);
    let events = page.until(|event| event["type"] == "question").await;
    assert_eq!(events.last().unwrap()["answers"], json!(["Install Docker", "I install it myself"]));
}

#[tokio::test]
async fn one_in_docker_desktop_stays_there_until_somebody_moves_it() {
    let page = on_windows(&["has/tilee", "has/image"]).await;
    assert_eq!(page.begin("", &[]).await, 204);
    assert_eq!(page.ends().await.0, 0);
    assert!(!page.there().join("linux").exists());
    assert!(page.calls("").contains(" --env TILEE_OWN_LINUX= "), "{}", page.calls(""));

    assert_eq!(page.begin("move", &[]).await, 204);
    let (code, words) = page.ends().await;
    assert_eq!(code, 0, "{words:?}");
    assert_eq!(page.arrived("image"), "the programs");
    assert_eq!((page.arrived("board-ws-ann-db"), page.arrived("tilee")), ("what is in board-ws-ann-db".to_owned(), "what is in tilee".to_owned()));
    let calls = page.calls("linux");
    assert!(calls.contains("volume create --label board.workspace=ann --label board.provisioned=main board-ws-ann-db\n"), "{calls}");
    // What is checked already is not fetched anew, and the server of before does not start again.
    assert!(!calls.contains("\npull") && calls.contains(" arrive\n"), "{calls}");
    assert!(page.calls("").contains("\nbring y\n") && page.calls("").contains("\ncarry y\n"), "{}", page.calls(""));
    let about = page.about().await;
    assert_eq!((&about["canLeaveDesktop"], &about["hasLeftOne"]), (&json!(false), &json!(true)));
    page.knows(|known| known["state"]["url"] == "linux").await;

    assert_eq!(page.begin("left", &[]).await, 204);
    let (code, words) = page.ends().await;
    assert_eq!(code, 0, "{words:?}");
    assert!(!page.there().join("has/tilee").exists() && page.there().join("linux/has/tilee").exists());
    assert_eq!(page.about().await["hasLeftOne"], false);
}

#[tokio::test]
async fn one_that_does_not_arrive_leaves_nothing_behind() {
    for fault in ["fails", "refused"] {
        let page = on_windows(&["has/tilee", "has/image", fault]).await;
        assert_eq!(page.begin("move", &[]).await, 204);
        let (code, words) = page.ends().await;
        assert_eq!(code, 1, "{fault}: {words:?}");
        assert!(!page.there().join("linux").exists() && page.there().join("has/tilee").exists(), "{fault}");
        assert_eq!((&page.about().await["canLeaveDesktop"], &page.about().await["hasLeftOne"]), (&json!(true), &json!(false)), "{fault}");
        // Its server hears that it did not get there, and starts again.
        assert_eq!(page.calls("").contains("carry \n"), fault == "fails", "{fault}: {}", page.calls(""));
    }
}

#[tokio::test]
async fn a_new_linux_takes_the_place_of_the_one_that_is_there() {
    for fault in ["", "unmade", "fails-next", "fails-next linux/stays-away"] {
        let page = on_windows(&[]).await;
        assert_eq!(page.about().await["hasOwnLinux"], false);
        assert_eq!(page.begin("", &[]).await, 204);
        assert_eq!(page.ends().await.0, 0);
        assert_eq!((&page.about().await["hasOwnLinux"], &*page.arrived("image")), (&json!(true), ""));
        for file in fault.split_whitespace() {
            std::fs::write(page.there().join(file), "").unwrap();
        }

        assert_eq!(page.begin("renew", &[]).await, 204);
        let (code, words) = page.ends().await;
        assert_eq!(code, i32::from(!fault.is_empty()), "{fault}: {words:?}");
        let last = match fault {
            "" => "Your Tilee runs in the new Linux now.",
            "unmade" => "The Linux wasn't renewed. Your Tilee still runs in the old one.",
            "fails-next" => "Your Tilee didn't work in the new Linux, so it runs in the old one again.",
            _ => "Your Tilee doesn't start in the old Linux either",
        };
        assert!(words.last().unwrap().starts_with(last), "{fault}: {words:?}");
        // What is there in the end came with the images from the one before, or is that one's own.
        assert_eq!(page.arrived("image"), if fault.is_empty() { "the programs" } else { "" }, "{fault}");
        assert!(page.there().join("linux/has/tilee").exists() && !page.there().join("next").exists() && !page.there().join("before").exists(), "{fault}");
        let calls = page.calls("");
        let began = calls.rfind("/tilee-docker makes other").unwrap();
        let does: Vec<_> =
            calls[began..].lines().filter_map(|call| call.split_once("/tilee-docker ")).map(|(_, does)| does).filter(|does| !does.starts_with("in ") && *does != "now").collect();
        let wanted: &[&str] = match fault {
            "" => &["makes other", "tries", "changes", "stays"],
            "unmade" => &["makes other", "stays"],
            _ => &["makes other", "tries", "changes", "back", "stays"],
        };
        assert_eq!(does, wanted, "{fault}: {calls}");
        let images =
            ["image save tilee-server:checked board-hub:latest caddy:2\n", "in other docker image load --quiet\n", "in other docker pull --quiet tailscale:1@sha256:72c1\n"];
        assert_eq!(images.iter().all(|call| calls.contains(call)), fault != "unmade", "{calls}");
        // One whose end nobody saw goes back before anything else is done.
        assert!(calls[..began].contains("/tilee-docker back\n"), "{calls}");
    }
}

/// Tilee Server 0.7 had its Docker in the small Linux itself, and its script says nothing when it is asked as it is now.
#[tokio::test]
async fn a_small_linux_from_before_is_taken_over() {
    let page = on_windows(&[]).await;
    assert_eq!(page.begin("", &[]).await, 204);
    assert_eq!(page.ends().await.0, 0);
    std::fs::write(page.there().join("of-before"), "#!/bin/sh\n# Written by Tilee Server 0.7.1\nexec dockerd\n").unwrap();
    assert_eq!(page.begin("setup", &[]).await, 204);
    let (code, words) = page.ends().await;
    assert_eq!(code, 0, "{words:?}");
    let calls = page.calls("");
    let after = &calls[calls.rfind("--terminate Tilee\n").unwrap()..];
    let [written, asked, runs] = [" /bin/sh -c cat > ", "/tilee-docker back\n", "/tilee-docker now\n"].map(|call| after.find(call).unwrap());
    assert!(written < asked && asked < runs && !page.there().join("of-before").exists(), "{after}");
    assert!(page.there().join("linux/has/tilee").exists());
}
