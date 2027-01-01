//! A server with some people, their browsers, and what it wrote to them and to its log.

use std::collections::{BTreeMap, HashMap};
use std::io;
use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, header};
use http_body_util::BodyExt as _;
use rusqlite::Connection;
use rusqlite::types::FromSql;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_boards::Boards;
use tilee_channels::Channels;
use tilee_chat::Chat;
use tilee_day::Day;
use tilee_entry::On;
use tilee_kit::clients::Client;
use tilee_kit::live::Topic;
use tilee_kit::secrets::hash;
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Console, Kit, Log, Refusal, Time, Tuning};
use tilee_mail::Post;
use tilee_model::Models;
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Certificate, RELAY_PASSWORD, RELAY_USER, Received, RelayStandIn};
use tilee_workbench::Workbench;
use tilee_workspaces::Workspaces;
use tower_service::Service as _;

use crate::device::ORIGIN;

/// 24 December 2026, 8:00:00.123.
pub const NOW: Time = Time(1_798_099_200_123);

/// Everybody's who has one.
pub const PASSWORD: &str = "correct horse battery";
/// What is kept of it, at a cost that lets a test ask for it often.
const KEPT: &str = "scrypt$16$8$1$BwcHBwcHBwcHBwcHBwcHBw$cEV-K__OeYWY_GTFKER-4xhs1WWKV3aYDDWox2i5QfK0VBuNLqu7CiC87jMollpLm6a9Rf1BaWQ0YMYkk3Zw9w";

/// The settings of a server that sends no mail.
pub const NO_MAIL: [(&str, &str); 6] = [("MAIL_FROM", ""), ("ADMIN_MAIL", ""), ("SMTP_HOST", ""), ("SMTP_PORT", ""), ("SMTP_USER", ""), ("SMTP_PASSWORD_FILE", "")];

pub struct World {
    pub kit: Arc<Kit>,
    router: Router,
    /// What another process does with the file.
    pub db: Connection,
    env: Env,
    /// What it wrote to its log at the start.
    started: Vec<String>,
    log: Lines,
    /// How many mails were looked at.
    seen: Mutex<usize>,
    stays: Arc<Stays>,
}

/// What stays when the server ends.
struct Stays {
    folder: TempDir,
    relay: RelayStandIn,
    certificate: Certificate,
}

pub type Lines = Arc<Mutex<Vec<String>>>;

impl World {
    /// With mail and passkeys, and with the persons Anna (1), whose e-mail address is `Anna@example.org`, and Berta (2),
    /// Anna's page account, the choir (3), and Carl (4), who has no password. The secret of each one's session is their
    /// handle.
    pub async fn new() -> Self {
        Self::with(&[]).await
    }

    /// The same with other settings.
    pub async fn with(settings: &[(&str, &str)]) -> Self {
        let (folder, certificate) = (tempfile::tempdir().unwrap(), Certificate::of(&["127.0.0.1"]));
        std::fs::write(folder.path().join("secret"), "07".repeat(32)).unwrap();
        std::fs::write(folder.path().join("relay"), RELAY_PASSWORD).unwrap();
        let (relay, clock) = (RelayStandIn::start(&certificate).await, Clock::new());
        clock.set(Some(NOW));
        let world = Self::open(Arc::new(Stays { folder, relay, certificate }), clock, settings).await.unwrap();
        world.does(&format!(
            "INSERT INTO users (id, handle, name, password, created_at, kind, workspace_mode) VALUES
               ('1', 'anna', 'Anna A.', '{KEPT}', '2026-12-01T00:00:00.000Z', 'person', 'hub'), ('2', 'berta', 'Berta', '{KEPT}', '2026-12-01T00:00:00.000Z', 'person', 'hub'),
               ('3', 'choir', 'The choir', '', '2026-12-01T00:00:00.000Z', 'page', 'hub'), ('4', 'carl', 'Carl', '', '2026-12-01T00:00:00.000Z', 'person', 'byo');
             INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('3', '1', '2026-12-01T00:00:00.000Z');"
        ));
        for (id, handle) in [("1", "anna"), ("2", "berta"), ("4", "carl")] {
            let at = "2026-12-24T07:30:00.000Z";
            world.db.execute("INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES (?1, ?2, ?3, ?3)", [&hash(handle), id, at]).unwrap();
        }
        world.has_address("1", "Anna@example.org");
        world
    }

    /// The server as it starts again, with these settings and what it had stored.
    pub async fn again(&self, settings: &[(&str, &str)]) -> Self {
        self.kit.work.settled().await;
        Self::open(Arc::clone(&self.stays), self.kit.clock.clone(), settings).await.unwrap()
    }

    /// Why the server does not start with these settings.
    pub async fn refuses(&self, settings: &[(&str, &str)]) -> String {
        Self::open(Arc::clone(&self.stays), self.kit.clock.clone(), settings).await.err().unwrap()
    }

    async fn open(stays: Arc<Stays>, clock: Clock, settings: &[(&str, &str)]) -> Result<Self, String> {
        let data = stays.folder.path().to_str().unwrap().to_owned();
        let (port, password) = (stays.relay.address.port().to_string(), format!("{data}/relay"));
        let server = [("MODE", "server"), ("DATA_DIR", &*data), ("PUBLIC_ORIGIN", ORIGIN), ("PAGES", "on"), ("PASSKEYS", "on"), ("EVENTS_TOKEN_FILE", "x"), ("ADMINS", "berta")];
        let relay = [("SMTP_HOST", "127.0.0.1"), ("SMTP_PORT", &*port), ("SMTP_USER", RELAY_USER), ("SMTP_PASSWORD_FILE", &*password)];
        let mail = [("MAIL_FROM", "Tilee <no-reply@example.org>"), ("ADMIN_MAIL", "operator@example.org")];
        let env: Env = server.into_iter().chain(relay).chain(mail).chain(settings.iter().copied()).collect();
        let (log, seen) = (Lines::default(), Mutex::new(stays.relay.mails().len()));
        let lines = Arc::clone(&log);
        let kit = Kit::open(&env, still(), clock, Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        let net = Net::new(Parts { authorities: vec![stays.certificate.pem()], ..Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let boards = Boards::new(&kit, &env, &workspaces).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let workbench = Arc::new(Workbench::new(&kit, &env, &channels, &workspaces, &boards).unwrap());
        let models = Models::read(&kit, &env, &net).map_err(|wrong| wrong.0)?;
        let chat = Chat::new(&kit, &workspaces, &boards, &channels, &workbench, Some(models.clone()));
        let day = Day::new(&kit, &channels, &boards, &workspaces, &workbench, &chat);
        let on = On { kit: &kit, net: &net, post: &post, channels: &channels, workspaces: &workspaces, boards: &boards, models: &models, chat: &chat, day: &day };
        let of_models = models.routes(|_| async { Err(Refusal::forbidden("no_agent", "no agent asks here")) });
        let router = tilee_entry::routes(&env, on).map_err(|wrong| wrong.0)?.and(boards.routes()).and(channels.routes()).and(of_models).serve(&kit);
        kit.work.settled().await;
        let file = PathBuf::from(data).join("hub.sqlite");
        let started = as_events(&log);
        Ok(Self { kit, router, db: Connection::open(file).unwrap(), env, started, log, seen, stays })
    }

    /// Somebody's who is not signed in.
    pub fn browser(&self) -> Browser {
        Browser { router: self.router.clone(), from: Ipv4Addr::new(192, 0, 2, 1).into(), cookies: Arc::default() }
    }

    /// The one of whoever has this handle.
    pub fn browser_of(&self, handle: &str) -> Browser {
        let browser = self.browser();
        browser.cookies.lock().unwrap().insert("__Host-board_session".into(), handle.into());
        browser
    }

    /// Somebody's who was signed in to the server before it started again.
    pub fn browser_like(&self, before: &Browser) -> Browser {
        Browser { cookies: Arc::clone(&before.cookies), ..self.browser() }
    }

    pub fn does(&self, sql: &str) {
        self.db.execute_batch(sql).unwrap();
    }

    /// Gives an account an e-mail address that is proven to be its person's.
    pub fn has_address(&self, account: &str, address: &str) {
        let insert = "INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?1, ?2, ?3, '2026-12-01T00:00:00.000Z')";
        self.db.execute(insert, [account, &address.to_lowercase(), address]).unwrap();
    }

    /// The deletion of an account begins.
    pub fn is_being_deleted(&self, account: &str) {
        let begins = "INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at)
                      SELECT id, handle, kind, workspace_mode, 'person', created_at, 'marked', created_at FROM users WHERE id = ?";
        self.db.execute(begins, [account]).unwrap();
    }

    /// The first column of the first row.
    pub fn finds<T: FromSql>(&self, sql: &str) -> T {
        self.db.query_one(sql, [], |row| row.get(0)).unwrap()
    }

    pub fn later(&self, how_long: Duration) {
        self.kit.clock.move_by(i64::try_from(how_long.as_millis()).unwrap());
    }

    /// Nobody looks anything up on the server until what this gives is dropped, and so whoever has to waits.
    pub fn stops(&self) -> Sender<()> {
        let (goes_on, stopped) = channel();
        drop(self.kit.look_at_all(move |_| Ok(stopped.recv().is_err())));
        goes_on
    }

    /// The way that its mails take.
    pub fn relay(&self) -> &RelayStandIn {
        &self.stays.relay
    }

    /// The mails that arrived since this was asked last.
    pub async fn letters(&self) -> Vec<Received> {
        self.kit.work.settled().await;
        let mails = self.stays.relay.mails();
        let seen = std::mem::replace(&mut *self.seen.lock().unwrap(), mails.len());
        mails.into_iter().skip(seen).collect()
    }

    /// The same, as whom each is for and what it is about.
    pub async fn mails(&self) -> Vec<String> {
        self.letters().await.into_iter().map(|mail| format!("{}: {}", mail.to, mail.subject)).collect()
    }

    /// The code of the one mail that arrived, which is for this address.
    pub async fn code_for(&self, address: &str) -> String {
        let letters = self.letters().await;
        let [letter] = &letters[..] else { panic!("one mail and not {letters:?}") };
        assert_eq!(letter.to, address);
        letter.subject.chars().filter(char::is_ascii_digit).collect()
    }

    /// The lines of the log since this was asked last, from the name of the event on, without those about the mail and
    /// those of the start.
    pub fn log(&self) -> Vec<String> {
        as_events(&self.log)
    }

    /// What the server said at its start that begins so, in no order.
    pub fn said_at_start(&self, beginning: &str) -> Vec<&str> {
        let mut said: Vec<_> = self.started.iter().map(String::as_str).filter(|line| line.starts_with(beginning)).collect();
        said.sort_unstable();
        said
    }

    /// Gives an operator's command on the server itself: how it ends, what it prints and what it says besides.
    pub async fn admin(&self, words: &[&str]) -> (u8, Vec<String>, String) {
        self.admin_answers(words, "").await
    }

    /// The same, and answers what it asks.
    pub async fn admin_answers(&self, words: &[&str], answer: &'static str) -> (u8, Vec<String>, String) {
        let words: Vec<_> = words.iter().map(|word| (*word).to_owned()).collect();
        let (clock, console) = (self.kit.clock.clone(), Arc::new(Terminal { answer, ..Terminal::default() }));
        let open = || Kit::open(&self.env, still(), clock, Log::new(Box::new(|line| panic!("{line}"))));
        let shown: Arc<dyn Console> = Arc::<Terminal>::clone(&console);
        let net = Net::new(Parts { authorities: vec![self.stays.certificate.pem()], ..Parts::default() }).unwrap();
        let code = tilee_entry::commands(&net).run(&words, &self.env, shown, open).await;
        let [out, err] = [&console.out, &console.err].map(|lines| std::mem::take(&mut *lines.lock().unwrap()));
        (code, out, err.join("\n"))
    }

    /// Every live event from now on, as who hears it and what it is called: `1 notices` of an account, `page 3 page`.
    pub fn hears(&self) -> Lines {
        let heard = Lines::default();
        let hears = Arc::clone(&heard);
        self.kit.live.watch(move |topic, event| {
            let who = match topic {
                Topic::Account(account) => account.to_string(),
                Topic::Page(account) => format!("page {account}"),
                Topic::Link(link) => format!("link {link}"),
                Topic::Operators => "operators".into(),
                Topic::Talks(person) => format!("talks {person}"),
            };
            hears.lock().unwrap().push(format!("{who} {}", event.name));
        });
        heard
    }

    /// All that the monitoring was told of new accounts and of signing in: what, of whom, and how.
    pub fn events(&self) -> Vec<String> {
        let events = self.kit.events().unwrap();
        events.keep(true).unwrap();
        let mut find = self.db.prepare("SELECT id, handle FROM users").unwrap();
        let accounts = find.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).unwrap().map(Result::unwrap);
        let accounts: Vec<_> = accounts.map(|(id, handle)| (json!(events.account(&id)), handle)).collect();
        let account = |name: &Value| accounts.iter().find(|(account, _)| account == name).map_or("nobody", |(_, handle)| handle);
        let all = events.after(None).unwrap().events.into_iter().filter(|event| event.kind.starts_with("signin.") || event.kind == "account.made");
        let line = all.map(|event| {
            let times = event.fields.get("count").map(|count| format!(", {count} times")).unwrap_or_default();
            format!("{} {} {}{times}", event.kind, account(&event.fields["account"]), event.fields["how"].as_str().unwrap())
        });
        line.collect()
    }
}

fn as_events(log: &Lines) -> Vec<String> {
    let lines = std::mem::take(&mut *log.lock().unwrap());
    lines.into_iter().map(|line| line.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")).filter(|line| !line.starts_with("mail.")).collect()
}

/// No round comes by itself, nobody waits long for a provider that is silent, and a file that somebody reads is tried again
/// at once.
fn still() -> Tuning {
    let waits = [("oidc", Duration::from_secs(1)), ("deletion-checkpoint", Duration::ZERO)];
    Tuning::trial(HashMap::new(), waits.map(|(name, wait)| (name.to_owned(), wait)).into(), HashMap::new())
}

/// Where an operator gives a command.
#[derive(Default)]
struct Terminal {
    /// What is typed there.
    answer: &'static str,
    out: Mutex<Vec<String>>,
    err: Mutex<Vec<String>>,
}

impl Console for Terminal {
    fn out(&self, line: String) {
        self.out.lock().unwrap().push(line);
    }

    fn say(&self, line: String) {
        self.err.lock().unwrap().push(line);
    }

    fn read(&self, _: u64) -> io::Result<Vec<u8>> {
        Ok(self.answer.as_bytes().to_vec())
    }
}

/// A browser on a page of the server. Clones are the same one.
#[derive(Clone)]
pub struct Browser {
    router: Router,
    from: Client,
    pub cookies: Arc<Mutex<BTreeMap<String, String>>>,
}

#[derive(Debug)]
pub struct Answered {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Value,
}

impl Answered {
    /// The code of a refusal; empty for another answer.
    pub fn code(&self) -> &str {
        self.body["error"]["code"].as_str().unwrap_or_default()
    }

    /// How long to wait, in seconds.
    pub fn wait(&self) -> u64 {
        self.headers[header::RETRY_AFTER].to_str().unwrap().parse().unwrap()
    }
}

impl Browser {
    /// The same, at another address of the internet.
    pub fn from(self, last: u8) -> Self {
        Self { from: Ipv4Addr::new(192, 0, 2, last).into(), ..self }
    }

    /// The same, at this address.
    pub fn at(self, address: &str) -> Self {
        Self { from: address.parse::<IpAddr>().unwrap().into(), ..self }
    }

    pub async fn asks(&self, method: &str, path: &str, body: Value) -> Answered {
        self.sends(Request::builder().method(method).uri(path).header(header::ORIGIN, ORIGIN), body).await
    }

    /// With the headers that are there, and no others but the cookies.
    pub async fn sends(&self, request: axum::http::request::Builder, body: Value) -> Answered {
        let cookies = self.cookies.lock().unwrap().iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>().join("; ");
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        let request = request.header(header::COOKIE, cookies).extension(self.from).body(body).unwrap();
        let response = self.router.clone().call(request).await.unwrap();
        let (head, body) = response.into_parts();
        for cookie in head.headers.get_all(header::SET_COOKIE) {
            let (cookie, how) = cookie.to_str().unwrap().split_once("; ").unwrap();
            let (name, value) = cookie.split_once('=').unwrap();
            let mut cookies = self.cookies.lock().unwrap();
            if how.starts_with("Max-Age=0;") {
                cookies.remove(name)
            } else {
                cookies.insert(name.into(), value.into())
            };
        }
        let body = body.collect().await.unwrap().to_bytes();
        Answered { status: head.status.as_u16(), headers: head.headers, body: serde_json::from_slice(&body).unwrap_or(json!(null)) }
    }

    /// What there is at a path.
    pub async fn sees(&self, path: &str) -> Value {
        let answered = self.asks("GET", path, json!(null)).await;
        assert_eq!(answered.status, 200, "{path}: {}", answered.body);
        answered.body
    }

    /// The handle of whoever is signed in here.
    pub async fn who(&self) -> Option<String> {
        self.asks("GET", "/api/me", json!(null)).await.body["user"]["handle"].as_str().map(str::to_owned)
    }
}
