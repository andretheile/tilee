//! A server with some people, their browsers, and what it wrote to them and to its log.

use std::collections::BTreeMap;
use std::net::Ipv4Addr;
use std::path::PathBuf;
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
use tilee_entry::Post;
use tilee_kit::clients::Client;
use tilee_kit::secrets::hash;
use tilee_kit::{Answer, Clock, Everyone, Kit, Log, Time, Tuning};
use tilee_rules::mails::{Mail, Report};
use tower_service::Service as _;

use crate::device::ORIGIN;

/// 24 December 2026, 8:00:00.123.
pub const NOW: Time = Time(1_798_099_200_123);

/// Everybody's who has one.
pub const PASSWORD: &str = "correct horse battery";
/// What is kept of it, at a cost that lets a test ask for it often.
const KEPT: &str = "scrypt$16$8$1$BwcHBwcHBwcHBwcHBwcHBw$cEV-K__OeYWY_GTFKER-4xhs1WWKV3aYDDWox2i5QfK0VBuNLqu7CiC87jMollpLm6a9Rf1BaWQ0YMYkk3Zw9w";

pub struct World {
    pub kit: Arc<Kit>,
    router: Router,
    /// What another process does with the file.
    pub db: Connection,
    mails: Lines,
    log: Lines,
    folder: Arc<TempDir>,
}

type Lines = Arc<Mutex<Vec<String>>>;

/// Writes down who gets which mail. That is all there is to see of it before the step that it is in is kept.
struct Mails(Lines);

impl Post for Mails {
    fn tell(&self, everyone: &Everyone<'_>, person: &str, mail: &Mail<'_>) -> Answer<()> {
        let (lines, line) = (self.0.clone(), format!("{person} {mail:?}"));
        everyone.after(move || lines.lock().unwrap().push(line));
        Ok(())
    }

    fn report(&self, everyone: &Everyone<'_>, report: &Report<'_>) -> Answer<()> {
        let (lines, line) = (self.0.clone(), format!("{report:?}"));
        everyone.after(move || lines.lock().unwrap().push(line));
        Ok(())
    }
}

impl World {
    /// With passkeys, and with the persons Anna (1) and Berta (2), Anna's page account, the choir (3), and Carl (4), who
    /// has no password. The secret of each one's session is their handle.
    pub async fn new() -> Self {
        Self::with(&[]).await
    }

    /// The same with other settings.
    pub async fn with(settings: &[(&str, &str)]) -> Self {
        let folder = Arc::new(tempfile::tempdir().unwrap());
        std::fs::write(folder.path().join("secret"), "07".repeat(32)).unwrap();
        let world = Self::open(folder, Clock::new(), settings).await;
        world.kit.clock.move_by(NOW.0 - world.kit.clock.now().0);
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
        world
    }

    /// The server as it starts again, with these settings and what it had stored.
    pub async fn again(&self, settings: &[(&str, &str)]) -> Self {
        Self::open(Arc::clone(&self.folder), self.kit.clock.clone(), settings).await
    }

    async fn open(folder: Arc<TempDir>, clock: Clock, settings: &[(&str, &str)]) -> Self {
        let data = folder.path().to_str().unwrap().to_owned();
        let usual =
            [("MODE", "server"), ("DATA_DIR", data.as_str()), ("PUBLIC_ORIGIN", ORIGIN), ("PAGES", "on"), ("PASSKEYS", "on"), ("EVENTS_TOKEN_FILE", "x"), ("ADMINS", "berta")];
        let env = usual.into_iter().chain(settings.iter().copied()).collect();
        let (mails, log) = (Lines::default(), Lines::default());
        let lines = Arc::clone(&log);
        let kit = Kit::open(&env, Tuning::default(), clock, Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
        let router = tilee_entry::routes(&kit, &env, Some(Arc::new(Mails(Arc::clone(&mails))))).unwrap().serve(&kit);
        kit.work.settled().await;
        let file = PathBuf::from(data).join("hub.sqlite");
        Self { kit, router, db: Connection::open(file).unwrap(), mails, log, folder }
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

    pub fn does(&self, sql: &str) {
        self.db.execute_batch(sql).unwrap();
    }

    /// Gives an account an e-mail address that is proven to be its person's.
    pub fn has_address(&self, account: &str, address: &str) {
        let insert = "INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES (?1, ?2, ?3, '2026-12-01T00:00:00.000Z')";
        self.db.execute(insert, [account, &address.to_lowercase(), address]).unwrap();
    }

    /// The first column of the first row.
    pub fn finds<T: FromSql>(&self, sql: &str) -> T {
        self.db.query_one(sql, [], |row| row.get(0)).unwrap()
    }

    pub fn later(&self, how_long: Duration) {
        self.kit.clock.move_by(i64::try_from(how_long.as_millis()).unwrap());
    }

    /// The mails since this was asked last.
    pub fn mails(&self) -> Vec<String> {
        std::mem::take(&mut self.mails.lock().unwrap())
    }

    /// The lines of the log since this was asked last, from the name of the event on.
    pub fn log(&self) -> Vec<String> {
        let lines = std::mem::take(&mut *self.log.lock().unwrap());
        lines.into_iter().map(|line| line.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")).collect()
    }

    /// All that the monitoring was told of signing in: what, of whom, and how.
    pub fn events(&self) -> Vec<String> {
        let events = self.kit.events().unwrap();
        events.keep(true).unwrap();
        let account = |name: &Value| ["1", "2", "3", "4"].into_iter().find(|id| *name == events.account(id)).unwrap_or("nobody");
        let all = events.after(None).unwrap().events.into_iter().filter(|event| event.kind.starts_with("signin."));
        let line = all.map(|event| {
            let times = event.fields.get("count").map(|count| format!(", {count} times")).unwrap_or_default();
            format!("{} {} {}{times}", event.kind, account(&event.fields["account"]), event.fields["how"].as_str().unwrap())
        });
        line.collect()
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

    /// The handle of whoever is signed in here.
    pub async fn who(&self) -> Option<String> {
        self.asks("GET", "/api/me", json!(null)).await.body["user"]["handle"].as_str().map(str::to_owned)
    }
}
