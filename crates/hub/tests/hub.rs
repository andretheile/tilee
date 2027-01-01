//! A whole hub, asked as a browser asks it. What its areas do is tested from outside, in `e2e/api`.

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};

use tempfile::TempDir;
use tilee_hub::{Hub, NotStarted, Parts, admin, api, image};
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Console, Log, Tuning};
use tilee_stand_ins::{APP, GitHubStandIn};
use tilee_storage::Tables;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};

struct World {
    folder: TempDir,
    ports: [u16; 2],
    log: Arc<Mutex<Vec<String>>>,
}

/// A port that stays free until a hub takes it: no other test gets the same one, and it is below those that the system
/// gives to whoever wants just any, and those of the tests from outside (`e2e/api/support/folders.ts`).
async fn free_port() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(19_000);
    loop {
        let port = NEXT.fetch_add(1, Ordering::Relaxed);
        if TcpListener::bind(("127.0.0.1", port)).await.is_ok() {
            return port;
        }
    }
}

impl World {
    async fn new() -> Self {
        Self { folder: tempfile::tempdir().unwrap(), ports: [free_port().await, free_port().await], log: Arc::default() }
    }

    fn env(&self, more: &[(&str, &str)]) -> Env {
        let [page, tiles] = self.ports.map(|port| port.to_string());
        let at = |name: &str| self.folder.path().join(name).to_str().unwrap().to_owned();
        let (data, build, gallery) = (at("data"), at("build"), concat!(env!("CARGO_MANIFEST_DIR"), "/../../gallery"));
        let all = [("MODE", "server"), ("DATA_DIR", &data), ("SHELL_DIST_DIR", &build), ("GALLERY_DIR", gallery), ("PORT", &page), ("WIDGET_PORT", &tiles)];
        all.iter().chain(more).copied().collect()
    }

    fn parts(&self) -> Parts {
        let lines = Arc::clone(&self.log);
        let log = Log::new(Box::new(move |line| lines.lock().unwrap().push(line)));
        Parts { tuning: Tuning::default(), clock: Clock::new(), log, net: tilee_net::Parts::default() }
    }

    async fn start(&self, more: &[(&str, &str)]) -> Result<Hub, NotStarted> {
        Hub::start(&self.env(more), self.parts()).await
    }

    /// The whole answer, as it comes over the wire.
    async fn asks(&self, port: usize, path: &str) -> String {
        let mut connection = TcpStream::connect(("127.0.0.1", self.ports[port])).await.unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nhost: localhost:{}\r\nconnection: close\r\n\r\n", self.ports[port]);
        connection.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        connection.read_to_string(&mut answer).await.unwrap();
        answer
    }
}

fn build(folder: &Path) {
    fs::create_dir_all(folder.join("assets")).unwrap();
    fs::write(folder.join("index.html"), "<head><title>Tilee</title></head>").unwrap();
    fs::write(folder.join("assets/a-1.js"), "tilee()").unwrap();
}

#[tokio::test]
async fn the_page_knows_what_it_may_ask() {
    let known = concat!(env!("CARGO_MANIFEST_DIR"), "/../../shell/src/server/api.ts");
    let world = World::new().await;
    // What a server has only where whoever runs it switched it on is there too: tiles between servers, mailboxes, the
    // proposals with the gallery's app, passkeys, other programs, and signing in through another service.
    let providers = world.folder.path().join("providers.json");
    fs::write(&providers, r#"{"providers":[{"id":"club","name":"Club","issuer":"https://club.example","clientId":"tilee","clientSecret":"none"}]}"#).unwrap();
    let key = world.folder.path().join("key.pem");
    fs::write(&key, GitHubStandIn::start(&[]).await.key()).unwrap();
    let switches = [
        ("SERVERS", "on"),
        ("PUBLIC_ORIGIN", "https://board.example.org"),
        ("WIDGET_ORIGIN", "https://tiles.example.org"),
        ("MAILBOXES", "on"),
        ("PASSKEYS", "on"),
        ("MCP", "on"),
        ("OIDC_FILE", providers.to_str().unwrap()),
        ("GALLERY_APP_ID", APP),
        ("GALLERY_APP_KEY_FILE", key.to_str().unwrap()),
    ];
    let api = api(&world.env(&switches), world.parts()).unwrap();
    if std::env::var_os("WRITE_API").is_some() {
        fs::write(known, &api).unwrap();
    }
    assert!(fs::read_to_string(known).unwrap_or_default() == api, "shell/src/server/api.ts is not as the hub's routes are; `pnpm api:types` writes it anew");
}

#[tokio::test]
async fn the_page_its_files_and_the_api_are_at_one_address() {
    let world = World::new().await;
    let revision = "a1".repeat(20);
    let hub = world.start(&[("REVISION", &revision)]).await.unwrap();
    let healthy = world.asks(0, "/api/health").await;
    assert!(
        healthy.starts_with("HTTP/1.1 200") && healthy.contains("cache-control: no-store") && healthy.ends_with(&format!(r#"{{"ok":true,"revision":"{revision}"}}"#)),
        "{healthy}"
    );
    assert!(world.asks(0, "/ann").await.starts_with("HTTP/1.1 503"));

    build(&world.folder.path().join("build"));
    let document = world.asks(0, "/ann").await;
    assert!(document.starts_with("HTTP/1.1 200") && document.contains(r#"<meta name="page-build" content=""#), "{document}");
    let policy = document.lines().find_map(|line| line.strip_prefix("content-security-policy: ")).unwrap();
    assert!(policy.contains(&format!("frame-src http://localhost:{};", world.ports[1])), "{policy}");
    assert!(document.contains("x-robots-tag: noindex, nofollow") && document.contains("cache-control: no-store"), "{document}");
    let file = world.asks(0, "/assets/a-1.js").await;
    assert!(file.ends_with("tilee()") && file.contains("x-content-type-options: nosniff"), "{file}");
    assert!(world.asks(0, "/manifest.webmanifest").await.contains(r#""short_name":"Tilee""#));
    for none in ["/assets/a-2.js", "/assets/a-1.js/"] {
        assert!(world.asks(0, none).await.starts_with("HTTP/1.1 404"), "{none}");
    }

    assert!(world.asks(0, "/api/provisioner/jobs").await.contains("no endpoint GET /api/provisioner/jobs"));
    for nothing in ["/api", "/api/", "/api/nothing"] {
        assert!(world.asks(0, nothing).await.starts_with("HTTP/1.1 401"), "{nothing}");
    }
    assert!(world.asks(1, "/").await.starts_with("HTTP/1.1 404"));
    let about = hub.about().await.unwrap();
    assert!(about.starts_with("Tilee hub, server mode\n  Board      http://localhost:") && about.contains("\n  Accounts   none yet"), "{about}");
    hub.kit().work.settled().await;
    hub.stop().await;
    assert!(TcpStream::connect(("127.0.0.1", world.ports[0])).await.is_err());
    // All that it says of itself is what it found in the gallery that comes with it.
    let log = world.log.lock().unwrap();
    assert!(log.len() == 1 && log[0].contains(" info  gallery.round gallery=product from=build ") && log[0].contains(" failed=0 "), "{log:?}");
}

#[tokio::test]
async fn a_server_without_boards_is_the_chat() {
    let world = World::new().await;
    build(&world.folder.path().join("build"));
    let hub = world.start(&[("BOARDS", "off"), ("APP_NAME", "Ours")]).await.unwrap();
    let begins = world.asks(0, "/").await;
    assert!(begins.starts_with("HTTP/1.1 303") && begins.contains("location: /chat\r\n") && begins.contains("cache-control: no-store"), "{begins}");
    // Somebody who comes back from another service to sign in is told how that went.
    for path in ["/?signin=failed", "/chat", "/settings", "/login", "/invite/aB1"] {
        let page = world.asks(0, path).await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains(r#"<meta name="boards" content="off" />"#), "{path}: {page}");
    }
    assert!(world.asks(0, "/chat.webmanifest").await.contains(r#""name":"Ours""#));
    let options = world.asks(0, "/api/signin/options").await;
    assert!(options.contains(r#""workspaceMode":"none""#), "{options}");
    hub.stop().await;

    let hub = world.start(&[]).await.unwrap();
    let begins = world.asks(0, "/").await;
    assert!(begins.starts_with("HTTP/1.1 200") && !begins.contains(r#"name="boards""#), "{begins}");
    hub.stop().await;
}

#[tokio::test]
async fn a_board_says_which_scripts_its_tiles_miss_and_an_unread_one_is_read() {
    let world = World::new().await;
    let folder = world.folder.path().join("board");
    fs::create_dir_all(folder.join("widgets/todo")).unwrap();
    fs::write(folder.join("widgets/todo/widget.json"), r#"{"title":"To do"}"#).unwrap();
    // Without a version it is another script tomorrow, so the hub asks nobody for it.
    fs::write(folder.join("widgets/todo/index.html"), r#"<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>"#).unwrap();
    let hub = world.start(&[("MODE", "local"), ("WORKSPACE_DIR", folder.to_str().unwrap())]).await.unwrap();

    let kit = hub.kit();
    let read = || kit.look_at_all(|all| Ok(all.db().query_row("SELECT COUNT(*) FROM tile_library_views", [], |row| row.get::<_, i64>(0))?));
    assert_eq!(read().await.unwrap(), 0);
    assert!(kit.work.round("libraries").await);
    kit.work.settled().await;
    assert_eq!(read().await.unwrap(), 2);

    let check = world.asks(0, "/api/check").await;
    assert!(check.starts_with("HTTP/1.1 200") && check.contains(r#""ok":false"#), "{check}");
    assert!(check.contains(r#"{"level":"error","file":"widgets/todo/index.html","message":""#) && check.contains("https://cdn.jsdelivr.net/npm/chart.js"), "{check}");
    hub.stop().await;
}

#[tokio::test]
async fn it_does_not_start_with_a_wrong_setting_or_a_port_that_is_taken() {
    let world = World::new().await;
    let why = |started: Result<Hub, NotStarted>| started.err().unwrap().to_string();
    assert_eq!(why(world.start(&[("REVISION", "main")]).await), "REVISION must be the whole id of a commit (40 or 64 hexadecimal digits), got \"main\"");
    assert_eq!(why(world.start(&[("EXTRA_CA_FILE", "/dev/null")]).await), "EXTRA_CA_FILE: a file of authorities holds no certificate that can be read");
    let _other = TcpListener::bind(("127.0.0.1", world.ports[1])).await.unwrap();
    let taken = why(world.start(&[]).await);
    assert!(taken.starts_with(&format!("cannot listen on 127.0.0.1 port {}", world.ports[1])), "{taken}");
}

#[tokio::test]
async fn whoever_runs_the_image_learns_how_it_is_and_what_data_is_there() {
    let world = World::new().await;
    let env = world.env(&[]);
    let known = format!("{} {}", Tables::HUB.newest(), Tables::HUB.oldest());
    assert!(!image::is_well(&env).await);
    assert_eq!(image::data_versions(&env).unwrap(), format!("none {known}"));

    let hub = world.start(&[]).await.unwrap();
    assert!(image::is_well(&env).await);
    assert_eq!(image::data_versions(&env).unwrap(), format!("{} {known}", Tables::HUB.newest()));
    hub.stop().await;
    assert!(!image::is_well(&env).await);
}

#[derive(Default)]
struct Said(Mutex<String>);

impl Console for Said {
    fn out(&self, line: String) {
        self.0.lock().unwrap().push_str(&line);
    }

    fn say(&self, line: String) {
        self.0.lock().unwrap().push_str(&line);
    }

    fn read(&self, _: u64) -> std::io::Result<Vec<u8>> {
        Ok(Vec::new())
    }
}

#[tokio::test]
async fn an_operators_command_is_explained() {
    let world = World::new().await;
    let said = Arc::new(Said::default());
    let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
    assert_eq!(admin(&world.env(&[]), &["help".to_owned()], Clock::new(), tilee_net::Parts::default(), console).await, 0);
    assert!(said.0.lock().unwrap().starts_with("Usage: tilee-hub admin <command>"));

    let said = Arc::new(Said::default());
    let console: Arc<dyn Console> = Arc::<Said>::clone(&said);
    assert_eq!(admin(&world.env(&[("EXTRA_CA_FILE", "/none")]), &["jobs".to_owned()], Clock::new(), tilee_net::Parts::default(), console).await, 1);
    assert!(said.0.lock().unwrap().starts_with("Configuration error: EXTRA_CA_FILE cannot be read: /none"));
}
