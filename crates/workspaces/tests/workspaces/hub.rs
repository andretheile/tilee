//! A hub with its workspaces, and those who connect to it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use axum::routing::get;
use axum::{Json, Router};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_channels::Channels;
use tilee_kit::live::{Event, Topic};
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Caller, Clock, Confirmed, Console, Everyone, Kit, Log, Place, Refusal, Routes, Time, Tuning, Who, secrets};
use tilee_mail::Post;
use tilee_net::{Net, Parts};
use tilee_stand_ins::{Certificate, RELAY_PASSWORD, RELAY_USER, Received, RelayStandIn};
use tilee_storage::Profile;
use tilee_workspaces::{Arrived, Left, MovedToHub, Paired, Printed, RemovalsChanged, RequestEnded, Trusted, Workspaces, commands};
use tokio::time::timeout;
use tower_service::Service as _;

/// A server with Anna and Ben, whose workspaces have the tokens `bw_anna` and `bw_ben`. Ben's is his own computer, and he
/// runs the server.
///
/// Its mails go to `anna@example.org` and so on, and those to whoever runs it to `ops@example.org`.
pub struct Hub {
    pub kit: Arc<Kit>,
    pub workspaces: Workspaces,
    router: Router,
    routes: Routes,
    news: Arc<Mutex<Vec<String>>>,
    log: Arc<Mutex<Vec<String>>>,
    world: World,
}

/// What stays when a hub ends.
struct World {
    data: TempDir,
    relay: RelayStandIn,
    certificate: Certificate,
    /// How many mails were looked at.
    read: AtomicUsize,
    /// What its operator set otherwise.
    set: Vec<(&'static str, &'static str)>,
}

/// When it starts.
pub const TIME: &str = "2026-06-01T12:00:00.000Z";

impl World {
    async fn new() -> Self {
        let certificate = Certificate::of(&["127.0.0.1"]);
        let data = tempfile::tempdir().unwrap();
        std::fs::write(data.path().join("password"), RELAY_PASSWORD).unwrap();
        Self { relay: RelayStandIn::start(&certificate).await, certificate, data, read: AtomicUsize::new(0), set: Vec::new() }
    }

    fn env(&self) -> Env {
        let file = |name: &str| self.data.path().join(name).to_str().unwrap().to_owned();
        [
            ("MODE", "server"),
            ("PUBLIC_ORIGIN", "https://tilee.example"),
            ("DATA_DIR", self.data.path().to_str().unwrap()),
            ("PROVISIONER_SOCKET", &file("hub.sock")),
            ("MAIL_FROM", "Tilee <no-reply@example.org>"),
            ("ADMIN_MAIL", "ops@example.org"),
            ("ADMINS", "ben"),
            ("SMTP_HOST", "127.0.0.1"),
            ("SMTP_PORT", &self.relay.address.port().to_string()),
            ("SMTP_USER", RELAY_USER),
            ("SMTP_PASSWORD_FILE", &file("password")),
        ]
        .into_iter()
        .chain(self.set.iter().copied())
        .collect()
    }
}

pub async fn hub() -> Hub {
    let hub = Hub::open(World::new().await, TIME.parse().unwrap()).await;
    let (anna, ben) = (secrets::hash("bw_anna"), secrets::hash("bw_ben"));
    hub.sql(&format!(
        "INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES
           ('anna', 'anna', 'Anna', '', '{TIME}', 'provisioned'), ('ben', 'ben', 'Ben', '', '{TIME}', 'byo');
         INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('anna', 'anna@example.org', 'anna@example.org', '{TIME}');
         INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{anna}', '{TIME}', 0), ('ben', '{ben}', '{TIME}', 1);"
    ))
    .await;
    hub
}

impl Hub {
    async fn open(world: World, at: Time) -> Self {
        let env = world.env();
        let clock = Clock::new();
        clock.set(Some(at));
        // No round comes by itself.
        let tuning = Tuning::trial(HashMap::new(), HashMap::new(), HashMap::new());
        let log = Arc::new(Mutex::new(Vec::new()));
        let writes = Arc::clone(&log);
        let writes = move |line: String| {
            assert!(line.contains(" info "), "{line}");
            writes.lock().unwrap().push(line);
        };
        let kit = Kit::open(&env, tuning, clock, Log::new(Box::new(writes))).unwrap();
        let news = Arc::new(Mutex::new(Vec::new()));
        let hears = |news: &Arc<Mutex<Vec<String>>>| {
            let news = Arc::clone(news);
            move |line: String| news.lock().unwrap().push(line)
        };
        let (arrived, left, paired, trusted, moved, ended) = (hears(&news), hears(&news), hears(&news), hears(&news), hears(&news), hears(&news));
        kit.on(move |Arrived { account }: &Arrived| arrived(format!("{account} arrived")));
        kit.on(move |Left { account }: &Left| left(format!("{account} left")));
        kit.on(move |Paired { account }: &Paired| paired(format!("{account} paired")));
        kit.on(move |Trusted { account }: &Trusted| trusted(format!("{account} trusted")));
        kit.on(move |MovedToHub { account, back }: &MovedToHub| moved(format!("{account} moved to the hub, {back:?}")));
        kit.on(move |RequestEnded { account, why }: &RequestEnded| ended(format!("{account} gets no workspace, {why:?}")));
        let other = hears(&news);
        kit.on(move |RemovalsChanged: &RemovalsChanged| other("other removals".to_owned()));
        knows_passwords(&kit);
        let net = Net::new(Parts { authorities: vec![world.certificate.pem()], ..Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let workspaces = Workspaces::new(&kit, &env, &post).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let lists = workspaces.clone();
        channels.lists(move |asker| lists.clone().notices(asker));
        // Its commands say what they were asked, and one of them a line for each account.
        let commands = async |args: Vec<String>| {
            let out = if args == ["workspaces"] { vec!["anna awake".to_owned(), "ben awake".to_owned(), "WORKSPACES 2".to_owned()] } else { vec![args.join(" ")] };
            Printed { code: 0, out, err: Vec::new() }
        };
        if let Some((socket, provisioners)) = workspaces.listen(commands).await.unwrap() {
            kit.work.stay(async { axum::serve(socket, provisioners).await.unwrap() });
        }
        let routes = workspaces.routes().and(channels.routes()).and(pairing(&workspaces, &kit));
        Self { router: routes.clone().serve(&kit), routes, kit, workspaces, news, log, world }
    }

    /// The same one after a restart.
    pub async fn again(self) -> Self {
        self.again_with(&[]).await
    }

    /// The same one after a restart with something else set.
    pub async fn again_with(mut self, set: &[(&'static str, &'static str)]) -> Self {
        let now = self.kit.clock.now();
        self.kit.close().await;
        self.world.set.extend(set);
        Self::open(self.world, now).await
    }

    pub fn socket(&self) -> PathBuf {
        self.world.data.path().join("hub.sock")
    }

    /// Waits until the log has a line with this in it.
    pub async fn logs(&self, what: &str) {
        let is_there = || self.log.lock().unwrap().iter().any(|line| line.contains(what));
        while !is_there() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    /// Whoever runs the server.
    pub fn operator(&self) -> Operator {
        Operator { env: self.world.env(), clock: self.kit.clock.clone() }
    }

    pub async fn admin(&self, words: &[&str]) -> Printed {
        self.operator().admin(words).await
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
        for round in ["provisioning", "sleep"] {
            assert!(self.kit.work.round(round).await);
        }
    }

    /// What was told since the last time, once all of it is.
    pub async fn news(&self) -> Vec<String> {
        self.ask(|_| ()).await;
        std::mem::take(&mut self.news.lock().unwrap())
    }

    /// The mails that came since the last time: to whom, the subject, and the text in one line, without what
    /// stands under every mail.
    pub async fn mails(&self) -> Vec<[String; 3]> {
        self.ask(|_| ()).await;
        self.kit.work.settled().await;
        let mails = self.world.relay.mails();
        let new = self.world.read.swap(mails.len(), Ordering::Relaxed);
        let text = |mail: &Received| mail.text.split("This address").next().unwrap().split_whitespace().collect::<Vec<_>>().join(" ");
        mails[new..].iter().map(|mail| [mail.to.clone(), mail.subject.clone(), text(mail)]).collect()
    }

    pub async fn status(&self, account: &'static str) -> Value {
        let workspaces = self.workspaces.clone();
        json!(self.ask(move |everyone| workspaces.status(everyone, account).unwrap()).await)
    }

    pub async fn sends(&self, request: Request<Body>) -> (u16, Body) {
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

    /// Somebody signs in, with a session of their name.
    pub async fn signs_in(&self, who: &str) {
        let session = secrets::hash(who);
        self.sql(&format!("INSERT OR IGNORE INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{session}', '{who}', '{TIME}', '2099-01-01T00:00:00.000Z')")).await;
    }

    /// Has somebody who is signed in with a session of their name do something: the status and the body, or the code of a
    /// refusal.
    pub async fn person(&self, who: &str, method: &str, path: &str, body: impl Into<Body>) -> (u16, String) {
        let request = Request::builder().method(method).uri(path).header(header::COOKIE, format!("__Host-board_session={who}"));
        let (status, body) = self.sends(request.header(header::ORIGIN, "https://tilee.example").body(body.into()).unwrap()).await;
        let body = to_bytes(body, 10_000).await.unwrap();
        if (200..300).contains(&status) {
            self.routes.gives(method, path, &serde_json::from_slice(&body).unwrap()).unwrap_or_else(|why| panic!("{method} {path}: {why}"));
        }
        answer(status, &body)
    }

    /// Hears what the pages of an account are told, beside what [`Self::bell`] hears.
    pub async fn page(&self, account: &str) -> Reader {
        self.hearing(Topic::Account(account.into()), |event| event.name != "notices").await
    }

    /// Hears when the list behind the bell is another: on the pages of an account, or of those who run the server.
    pub async fn bell(&self, of: Option<&str>) -> Reader {
        self.hearing(of.map_or(Topic::Operators, |account| Topic::Account(account.into())), |event| event.name == "notices").await
    }

    async fn hearing(&self, topic: Topic, which: fn(&Event) -> bool) -> Reader {
        use axum::response::IntoResponse as _;
        let hears = self.kit.live.open().hearing_as(topic, move |event| which(event).then(|| event.clone()));
        let mut reader = Reader(hears.into_response().into_body());
        reader.frame().await.unwrap();
        reader
    }
}

/// Everybody's password is `right`. What follows it in the same breath happens while it is checked, in SQL.
fn knows_passwords(kit: &Arc<Kit>) {
    let of = Arc::downgrade(kit);
    kit.confirms_with(move |_, password, place| {
        assert_eq!(place, Place::Workspace);
        let kit = of.upgrade().unwrap();
        async move {
            let password = password.as_str().ok_or_else(|| Refusal::invalid("password_required", ""))?;
            let meanwhile = password.strip_prefix("right").ok_or_else(|| Refusal::unknown("wrong_password", ""))?.to_owned();
            kit.change_all(move |everyone| Ok(everyone.db().execute_batch(&meanwhile)?)).await?;
            Ok(Confirmed::default())
        }
    });
}

/// As the boards show it.
fn pairing(workspaces: &Workspaces, kit: &Arc<Kit>) -> Routes {
    let (workspaces, kit) = (workspaces.clone(), Arc::downgrade(kit));
    let shows = async move |caller: Caller| {
        let pairing = kit.upgrade().unwrap().look_at_all(move |everyone| workspaces.pairing(everyone, &caller));
        pairing.await.map(Json)
    };
    Routes::new().at("/api/me/workspace", Who::PERSON, get(shows))
}

pub struct Operator {
    env: Env,
    clock: Clock,
}

impl Operator {
    /// Gives a command, which another process does than the hub.
    pub async fn admin(&self, words: &[&str]) -> Printed {
        let words: Vec<_> = words.iter().map(|word| (*word).to_owned()).collect();
        let console = Arc::new(Terminal::default());
        let open = || Kit::open(&self.env, Tuning::default(), self.clock.clone(), Log::new(Box::new(|line| panic!("{line}"))));
        let shown: Arc<dyn Console> = Arc::<Terminal>::clone(&console);
        let code = commands().run(&words, &self.env, shown, open).await;
        let [out, err] = [&console.out, &console.err].map(|lines| lines.lock().unwrap().clone());
        Printed { code, out, err }
    }
}

/// Where an operator gives a command.
#[derive(Default)]
struct Terminal {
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

    fn read(&self, _: u64) -> std::io::Result<Vec<u8>> {
        Ok(Vec::new())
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
        said(name, &self.frame().await.expect("the line is open"))
    }

    /// The next event, if it comes within this time.
    pub async fn has_heard(&mut self, name: &str, wait: Duration) -> Option<Value> {
        let frame = timeout(wait, self.0.frame()).await.ok()??.ok()?.into_data().unwrap();
        Some(said(name, std::str::from_utf8(&frame).unwrap()))
    }

    pub async fn is_quiet(&mut self) -> bool {
        timeout(Duration::from_millis(20), self.0.frame()).await.is_err()
    }

    pub async fn ends(mut self) -> bool {
        self.frame().await.is_none()
    }
}

/// What an event of this name says.
fn said(name: &str, frame: &str) -> Value {
    let data = frame.strip_prefix(&format!("event: {name}\ndata: ")).unwrap_or_else(|| panic!("{name}: {frame}"));
    serde_json::from_str(data).unwrap()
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

/// Workspaces of a hub that sends no mail, or why it does not start.
pub fn without_mail(kit: &Arc<Kit>, env: &Env) -> Result<Workspaces, String> {
    let post = Post::open(kit, env, &Net::new(Parts::default()).unwrap()).unwrap();
    Workspaces::new(kit, env, &post).map_err(|wrong| wrong.to_string())
}
