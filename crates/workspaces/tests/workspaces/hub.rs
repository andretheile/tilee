//! A hub with its workspaces, and those who connect to it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_kit::live::Topic;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Everyone, Kit, Log, Time, Tuning, secrets};
use tilee_rules::mails::{Mail, Report};
use tilee_storage::Profile;
use tilee_workspaces::{Arrived, Left, MovedToHub, Paired, Printed, Trusted, Workspaces, Writes};
use tokio::time::timeout;
use tower_service::Service as _;

/// A server with Anna and Ben, whose workspaces have the tokens `bw_anna` and `bw_ben`. Ben's is his own computer.
pub struct Hub {
    pub kit: Arc<Kit>,
    pub workspaces: Workspaces,
    router: Router,
    news: Arc<Mutex<Vec<String>>>,
    letters: Letters,
    data: TempDir,
}

/// When it starts.
pub const TIME: &str = "2026-06-01T12:00:00.000Z";

/// What was written to people.
#[derive(Clone, Default)]
pub struct Letters(Arc<Mutex<Vec<String>>>);

impl Writes for Letters {
    fn to_person(&self, _: &Everyone<'_>, account: &str, mail: &Mail<'_>) -> Answer<()> {
        self.0.lock().unwrap().push(format!("{} to {account}", mail.kind()));
        Ok(())
    }

    fn to_operators(&self, _: &Everyone<'_>, report: &Report<'_>) -> Answer<()> {
        let Report::WorkspaceFailed { handle, code, message } = report else { panic!("{report:?}") };
        self.0.lock().unwrap().push(format!("{} @{handle} {code}: {message}", report.kind()));
        Ok(())
    }
}

pub async fn hub() -> Hub {
    let hub = Hub::open(tempfile::tempdir().unwrap(), TIME.parse().unwrap()).await;
    let (anna, ben) = (secrets::hash("bw_anna"), secrets::hash("bw_ben"));
    hub.sql(&format!(
        "INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES
           ('anna', 'anna', 'Anna', '', '{TIME}', 'provisioned'), ('ben', 'ben', 'Ben', '', '{TIME}', 'byo');
         INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{anna}', '{TIME}', 0), ('ben', '{ben}', '{TIME}', 1);"
    ))
    .await;
    hub
}

impl Hub {
    async fn open(data: TempDir, at: Time) -> Self {
        let socket = data.path().join("hub.sock");
        let env = [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example"), ("PROVISIONER_SOCKET", socket.to_str().unwrap())];
        let env: Env = env.into_iter().collect();
        let clock = Clock::new();
        clock.set(Some(at));
        // No round comes by itself.
        let tuning = Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new());
        let log = Log::new(Box::new(|line| assert!(line.contains(" info "), "{line}")));
        let kit = Kit::open(&env, tuning, clock, log).unwrap();
        let news = Arc::new(Mutex::new(Vec::new()));
        let hears = |news: &Arc<Mutex<Vec<String>>>| {
            let news = Arc::clone(news);
            move |line: String| news.lock().unwrap().push(line)
        };
        let (arrived, left, paired, trusted, moved) = (hears(&news), hears(&news), hears(&news), hears(&news), hears(&news));
        kit.on(move |Arrived { account, first }: &Arrived| arrived(format!("{account} arrived{}", if *first { " for the first time" } else { "" })));
        kit.on(move |Left { account }: &Left| left(format!("{account} left")));
        kit.on(move |Paired { account }: &Paired| paired(format!("{account} paired")));
        kit.on(move |Trusted { account }: &Trusted| trusted(format!("{account} trusted")));
        kit.on(move |MovedToHub { account, back }: &MovedToHub| moved(format!("{account} moved to the hub, {back:?}")));
        let letters = Letters::default();
        let workspaces = Workspaces::new(&kit, &env, letters.clone()).unwrap();
        // Its commands say what they were asked, and one of them a line for each account.
        let commands = async |args: Vec<String>| {
            let out = if args == ["workspaces"] { vec!["anna awake".to_owned(), "ben awake".to_owned(), "WORKSPACES 2".to_owned()] } else { vec![args.join(" ")] };
            Printed { code: 0, out, err: Vec::new() }
        };
        workspaces.listen(commands).await.unwrap();
        Self { router: workspaces.routes().serve(&kit), kit, workspaces, news, letters, data }
    }

    /// The same one after a restart.
    pub async fn again(self) -> Self {
        let now = self.kit.clock.now();
        self.kit.close().await;
        Self::open(self.data, now).await
    }

    pub fn socket(&self) -> PathBuf {
        self.data.path().join("hub.sock")
    }

    pub async fn sql(&self, sql: &str) {
        let sql = sql.to_owned();
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    pub async fn ask<T: Send + 'static>(&self, what: impl FnOnce(&Everyone<'_>) -> T + Send + 'static) -> T {
        self.kit.look_at_all(move |everyone| Ok(what(everyone))).await.unwrap()
    }

    pub async fn change<T: Send + 'static>(&self, account: &'static str, what: impl FnOnce(&Workspaces, &Everyone<'_>, &Profile) -> Answer<T> + Send + 'static) -> Answer<T> {
        let workspaces = self.workspaces.clone();
        self.kit.change_all(move |everyone| what(&workspaces, everyone, &everyone.account(account)?.unwrap())).await
    }

    /// Moves the clock, and lets the hub look at what is due then.
    pub async fn passes(&self, seconds: i64) {
        self.kit.clock.move_by(seconds * 1000);
        assert!(self.kit.work.round("provisioning").await);
    }

    /// What was told since the last time, once all of it is.
    pub async fn news(&self) -> Vec<String> {
        self.ask(|_| ()).await;
        std::mem::take(&mut self.news.lock().unwrap())
    }

    pub async fn letters(&self) -> Vec<String> {
        self.ask(|_| ()).await;
        std::mem::take(&mut self.letters.0.lock().unwrap())
    }

    pub async fn status(&self, account: &'static str) -> Value {
        let workspaces = self.workspaces.clone();
        json!(self.ask(move |everyone| workspaces.status(everyone, account).unwrap()).await)
    }

    async fn sends(&self, request: Request<Body>) -> (u16, Body) {
        let response = self.router.clone().call(request).await.unwrap();
        (response.status().as_u16(), response.into_body())
    }

    pub async fn connects(&self, token: &str, knows: &str) -> Result<Reader, u16> {
        let request = Request::get("/api/workspace/triggers").header(header::AUTHORIZATION, format!("Bearer {token}")).header("x-board-knows", knows);
        let (status, body) = self.sends(request.body(Body::empty()).unwrap()).await;
        if status != 200 {
            return Err(status);
        }
        let mut reader = Reader(body);
        assert!(reader.frame().await.unwrap().contains(": connected"));
        // Everybody has heard of it.
        self.ask(|_| ()).await;
        Ok(reader)
    }

    /// The status and the body, or the code of a refusal.
    pub async fn posts(&self, token: &str, path: &str, body: impl Into<Body>) -> (u16, String) {
        let request = Request::post(format!("/api/workspace/{path}")).header(header::AUTHORIZATION, format!("Bearer {token}"));
        let (status, body) = self.sends(request.body(body.into()).unwrap()).await;
        answer(status, &to_bytes(body, 10_000).await.unwrap())
    }

    pub async fn page(&self, account: &str) -> Reader {
        use axum::response::IntoResponse as _;
        let mut reader = Reader(self.kit.live.open().hearing(Topic::Account(account.into())).into_response().into_body());
        reader.frame().await.unwrap();
        reader
    }
}

/// Who hears a live connection.
pub struct Reader(pub Body);

impl Reader {
    pub async fn frame(&mut self) -> Option<String> {
        let frame = timeout(Duration::from_secs(5), self.0.frame()).await.expect("something is said").transpose().ok()??;
        Some(String::from_utf8(frame.into_data().unwrap().to_vec()).unwrap())
    }

    /// The next event of this name, with what it says.
    pub async fn hears(&mut self, name: &str) -> Value {
        let frame = self.frame().await.expect("the line is open");
        let data = frame.strip_prefix(&format!("event: {name}\ndata: ")).unwrap_or_else(|| panic!("{name}: {frame}"));
        serde_json::from_str(data).unwrap()
    }

    pub async fn is_quiet(&mut self) -> bool {
        timeout(Duration::from_millis(20), self.0.frame()).await.is_err()
    }

    pub async fn ends(mut self) -> bool {
        self.frame().await.is_none()
    }
}

/// The status and the body, or the code of a refusal.
pub fn answer(status: u16, body: &[u8]) -> (u16, String) {
    let body: Value = serde_json::from_slice(body).unwrap();
    (status, body["error"]["code"].as_str().map_or_else(|| body.to_string(), ToOwned::to_owned))
}

pub fn ok() -> (u16, String) {
    (200, r#"{"ok":true}"#.to_owned())
}

pub fn refused(status: u16, code: &str) -> (u16, String) {
    (status, code.to_owned())
}
