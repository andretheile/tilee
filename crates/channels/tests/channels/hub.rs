//! A hub that has nothing but its channels, with stand-ins for the relay of its mails, for the push services and for
//! Telegram.

use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderValue, Request, header};
use serde_json::{Value, json};
use tempfile::TempDir;
use tilee_channels::{Channels, Message, Notice, PhoneGone, Remark, To, Went};
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Clock, Everyone, Kit, Log, Refusal, Time, Tuning, secrets};
use tilee_mail::Post;
use tilee_net::{Lookup, Net, Parts, Reach};
use tilee_rules::Language;
use tilee_stand_ins::{Certificate, Device, PushStandIn, RELAY_PASSWORD, RELAY_USER, RelayStandIn, TelegramStandIn};
use tower_service::Service as _;

pub const PAGE: &str = "https://board.example.org";
pub const NOW: Time = Time(1_798_099_200_000);
pub const MINUTE: i64 = 60_000;
const IPHONE: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

/// What stays when a hub ends.
pub struct World {
    pub relay: RelayStandIn,
    pub push: PushStandIn,
    pub telegram: TelegramStandIn,
    authorities: Vec<Vec<u8>>,
    data: TempDir,
}

pub struct Hub {
    pub kit: Arc<Kit>,
    pub channels: Channels,
    router: Router,
    log: Arc<Mutex<Vec<String>>>,
    news: Arc<Mutex<Vec<String>>>,
    /// What waits for Anna, and what else is listed for her.
    pub listed: Arc<Mutex<Vec<Notice>>>,
}

impl World {
    pub async fn new() -> Self {
        let (of_relay, of_push) = (Certificate::of(&["127.0.0.1"]), PushStandIn::certificate());
        let data = tempfile::tempdir().unwrap();
        fs::write(data.path().join("password"), RELAY_PASSWORD).unwrap();
        let (relay, push) = (RelayStandIn::start(&of_relay).await, PushStandIn::start(&of_push).await);
        let telegram = TelegramStandIn::start().await;
        fs::write(data.path().join("token"), telegram.token()).unwrap();
        Self { relay, push, telegram, authorities: vec![of_relay.pem(), of_push.pem()], data }
    }

    /// Anna, who reads German and has a confirmed address, and Bo, who has none, signed in with sessions of their names.
    pub async fn with_people() -> (Self, Hub) {
        let world = Self::new().await;
        let hub = world.hub(&[]).await;
        hub.people().await;
        (world, hub)
    }

    /// The same, and the server has its bot.
    pub async fn with_bot() -> (Self, Hub) {
        let world = Self::new().await;
        let hub = world.hub_with_bot().await;
        hub.people().await;
        (world, hub)
    }

    pub async fn hub_with_bot(&self) -> Hub {
        let token = self.data.path().join("token").display().to_string();
        self.hub(&[("TELEGRAM_TOKEN_FILE", &token), ("TELEGRAM_API_URL", &self.telegram.url())]).await
    }

    pub async fn hub(&self, more: &[(&str, &str)]) -> Hub {
        let (port, data) = (self.relay.address.port().to_string(), self.data.path().display().to_string());
        let password = self.data.path().join("password").display().to_string();
        let mut env: HashMap<&str, &str> = HashMap::from([
            ("MODE", "server"),
            ("PUBLIC_ORIGIN", PAGE),
            ("DATA_DIR", &data),
            ("ADMINS", "anna"),
            ("MAIL_FROM", "Tilee <no-reply@example.org>"),
            ("SMTP_HOST", "127.0.0.1"),
            ("SMTP_PORT", &port),
            ("SMTP_USER", RELAY_USER),
            ("SMTP_PASSWORD_FILE", &password),
        ]);
        env.extend(more.iter().copied());
        let env: Env = env.into_iter().filter(|(_, value)| !value.is_empty()).collect();
        let (log, news, listed) = (Arc::<Mutex<Vec<String>>>::default(), Arc::<Mutex<Vec<String>>>::default(), Arc::<Mutex<Vec<Notice>>>::default());
        let lines = Arc::clone(&log);
        let clock = Clock::new();
        clock.set(Some(NOW));
        let waits = HashMap::from([("device-waits-gather".to_owned(), Duration::from_millis(5)), ("telegram-offline-again".to_owned(), Duration::from_millis(5))]);
        let log_to = Log::new(Box::new(move |line| lines.lock().unwrap().push(line[25..].replacen("info  ", "", 1).replacen("warn  ", "", 1))));
        let kit = Kit::open(&env, Tuning::trial(HashMap::new(), waits, HashMap::new()), clock, log_to).unwrap();
        let hears = Arc::clone(&news);
        kit.on(move |remark: &Remark| {
            let place = remark.tile_chat.as_deref().map(|tile| format!(" in the chat of {tile}")).unwrap_or_default();
            hears.lock().unwrap().push(format!("{}{place}: {}", remark.account, remark.sentence.text));
        });
        let hears = Arc::clone(&news);
        kit.on(move |gone: &PhoneGone| hears.lock().unwrap().push(format!("{} has no phone", gone.account)));
        let push = self.push.address();
        let lookup = Lookup::new(move |_, _| async move { Ok(vec![push]) });
        let net = Net::new(Parts { reach: Reach::only(|_| true), lookup, authorities: self.authorities.clone(), ..Parts::default() }).unwrap();
        let post = Post::open(&kit, &env, &net).unwrap();
        let channels = Channels::open(&kit, &env, &net, &post).unwrap();
        let lists = Arc::clone(&listed);
        channels.lists(move |asker| {
            let is_hers = &*asker.account == "anna" && asker.is_admin && asker.language == Language::De;
            std::future::ready(Ok(if is_hers { lists.lock().unwrap().clone() } else { Vec::new() }))
        });
        let router = channels.routes().serve(&kit);
        let hub = Hub { kit, channels, router, log, news, listed };
        hub.kit.work.settled().await;
        hub
    }
}

impl Hub {
    pub async fn people(&self) {
        let sessions = ["anna", "bo"].map(|who| format!("('{}', '{who}', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')", secrets::hash(who))).join(",");
        self.sql(format!(
            "INSERT INTO users (id, handle, name, password, created_at, language) VALUES
               ('anna', 'anna', 'Anna', 'x', '2026-01-01T00:00:00.000Z', 'de'), ('bo', 'bo', 'Bo', 'x', '2026-01-01T00:00:00.000Z', NULL);
             INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('anna', 'anna@example.org', 'Anna@example.org', '2026-01-01T00:00:00.000Z');
             INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES {sessions};"
        ))
        .await;
    }

    /// Does something in one step.
    pub async fn step<T: Send + 'static>(&self, step: impl FnOnce(&Channels, &Everyone<'_>) -> Answer<T> + Send + 'static) -> Answer<T> {
        let channels = self.channels.clone();
        let done = self.kit.change_all(move |everyone| step(&channels, everyone)).await;
        self.kit.work.settled().await;
        done
    }

    pub async fn sql(&self, sql: String) {
        self.step(move |_, everyone| Ok(everyone.db().execute_batch(&sql)?)).await.unwrap();
    }

    pub async fn tell(&self, person: &'static str, to: To<'static>, message: Message) -> Result<Vec<Went>, Refusal> {
        self.step(move |channels, everyone| channels.tell(everyone, person, to, &message)).await
    }

    /// The status, and the JSON or the code of what was refused.
    pub async fn asks(&self, who: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::HOST, "board.example.org")
            .header(header::ORIGIN, HeaderValue::from_static(PAGE))
            .header(header::USER_AGENT, IPHONE)
            .header(header::COOKIE, format!("__Host-board_session={who}"));
        let body = if body.is_null() { Body::empty() } else { Body::from(body.to_string()) };
        let response = self.router.clone().call(request.body(body).unwrap()).await.unwrap();
        let status = response.status().as_u16();
        let body: Value = serde_json::from_slice(&to_bytes(response.into_body(), 1_000_000).await.unwrap()).unwrap();
        self.kit.work.settled().await;
        (status, if status < 400 { body } else { body["error"]["code"].clone() })
    }

    /// Has a person allow notifications on a device of theirs, and gives its id.
    pub async fn allows(&self, who: &str, device: &Device) -> String {
        let (status, answer) = self.asks(who, "POST", "/api/channels/device", subscription(device)).await;
        assert_eq!(status, 201, "{answer}");
        answer["device"]["id"].as_str().unwrap().to_owned()
    }

    /// Lets time go by, and what is due then happen.
    pub async fn later(&self, ms: i64) {
        self.kit.clock.move_by(ms);
        for round in ["mail", "device-waits", "devices", "telegram", "telegram-files", "telegram-inbox", "telegram-topics"] {
            self.kit.work.round(round).await;
            self.kit.work.settled().await;
        }
    }

    /// What the log says since it was asked last.
    pub fn log(&self) -> Vec<String> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }

    /// What the areas above heard since they were asked last.
    pub fn news(&self) -> Vec<String> {
        std::mem::take(&mut *self.news.lock().unwrap())
    }
}

pub fn subscription(device: &Device) -> Value {
    let [endpoint, p256dh, auth] = device.subscription();
    json!({ "endpoint": endpoint, "keys": { "p256dh": p256dh, "auth": auth } })
}

impl World {
    /// What a device showed: what stands above, the text, the page's path, and the number on the icon.
    pub fn shown_on(&self, device: &Device) -> Vec<[String; 4]> {
        let read = |body: &[u8]| {
            let message: Value = serde_json::from_str(&device.read(body).unwrap()).unwrap();
            let of = |name: &str| message["notification"][name].as_str().unwrap().to_owned();
            [of("title"), of("body"), of("navigate").replacen(PAGE, "", 1), message["app_badge"].as_str().unwrap().to_owned()]
        };
        self.push.taken_for(device, PAGE).iter().map(|asked| read(&asked.body)).collect()
    }
}
