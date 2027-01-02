//! What whoever runs the server can watch of it.
//!
//! - Its numbers and what happens on it, for programs that they run beside it (`docs/running-a-server.md`, "Metrics for Prometheus",
//!   and `docs/events.md`). These are asked for at a port of their own and never at the page's or the tiles', and beyond
//!   this machine only with a token, one for each of the two. A token lies in a file, never in the environment.
//! - Its load: the same numbers in words, for `tilee-hub admin load` and in the log. The command is a process of its own, so
//!   the hub writes them down for it.

use std::fmt::Write as _;
use std::fs;
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::Router;
use axum::extract::Request;
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use serde::{Deserialize, Serialize};
use tilee_kit::numbers::{Reading, Spread, Value};
use tilee_kit::secrets::{hash, is_same};
use tilee_kit::settings::{Env, Wrong};
use tilee_kit::{Answer, Commands, Failed, Kit, Order, Refusal, Time};
use tilee_web::{Door, Serving};
use tokio::net::TcpListener;
use tokio::task::spawn_blocking;

use crate::process::Process;

/// The port for monitoring programs, and what they show there.
pub(crate) struct Monitoring {
    at: Option<SocketAddr>,
    tokens: Tokens,
}

/// The hashes of the tokens.
#[derive(Default)]
struct Tokens {
    /// Without one the numbers are for everybody who reaches the port, which then nobody does from another machine.
    numbers: Option<String>,
    /// Without one there are no events to read.
    events: Option<String>,
}

const NUMBERS_TOKEN: Token = Token { setting: "METRICS_TOKEN_FILE", told: "METRICS_TOKEN", about: "docs/running-a-server.md, \"Metrics for Prometheus\"" };
const EVENTS_TOKEN: Token = Token { setting: "EVENTS_TOKEN_FILE", told: "EVENTS_TOKEN", about: "docs/events.md" };

struct Token {
    setting: &'static str,
    /// The setting that people take for it.
    told: &'static str,
    about: &'static str,
}

impl Token {
    /// The hash of the token in the file that is set. What is wrong with a file names the file, and nothing that is in it.
    fn read(&self, env: &Env) -> Result<Option<String>, Wrong> {
        let Self { setting, told, about } = self;
        if env.get(told).is_some() {
            return Err(Wrong(format!("{told} is set: a token is never in the environment. Put it into a file and name the file in {setting} ({about})")));
        }
        let Some(file) = env.get(setting) else { return Ok(None) };
        let text = fs::read(file).map_err(|error| Wrong(format!("{setting} {file} cannot be read by the hub's user: {error} ({about})")))?;
        let token = text.strip_suffix(b"\n").map_or(&*text, |text| text.strip_suffix(b"\r").unwrap_or(text));
        match std::str::from_utf8(token) {
            Ok(token) if (32..=512).contains(&token.len()) && token.bytes().all(|byte| byte.is_ascii_graphic()) => Ok(Some(hash(token))),
            _ => Err(Wrong(format!("{setting} {file} holds no token: 32 to 512 printable ASCII characters without spaces ({about})"))),
        }
    }
}

impl Monitoring {
    /// `taken` are the ports of the hub's own.
    pub fn read(env: &Env, taken: [u16; 2]) -> Result<Self, Wrong> {
        let tokens = Tokens { numbers: NUMBERS_TOKEN.read(env)?, events: EVENTS_TOKEN.read(env)? };
        let host = match env.get("METRICS_HOST") {
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
            Some(host) => host.parse().map_err(|_| Wrong(format!("METRICS_HOST must be an IP address such as 127.0.0.1, got \"{host}\"")))?,
        };
        if env.get("METRICS_PORT").is_none() {
            return match &tokens {
                Tokens { numbers: Some(_), .. } => Err(Wrong("METRICS_TOKEN_FILE is set without METRICS_PORT: set both, or neither (compose/metrics.yaml sets both)".into())),
                Tokens { events: Some(_), .. } => Err(Wrong(
                    "EVENTS_TOKEN_FILE is set without METRICS_PORT: the events are read at the listener for Prometheus (compose/events.yaml goes with compose/metrics.yaml)".into(),
                )),
                _ => Ok(Self { at: None, tokens }),
            };
        }
        let port = env.port("METRICS_PORT", 0)?;
        if port == 0 {
            return Err(Wrong("METRICS_PORT must be a port number from 1 to 65535, got \"0\"".into()));
        }
        if taken.contains(&port) {
            let [page, tiles] = taken;
            return Err(Wrong(format!("METRICS_PORT ({port}) must differ from PORT ({page}) and WIDGET_PORT ({tiles})")));
        }
        if tokens.numbers.is_none() && !host.is_loopback() {
            return Err(Wrong(format!(
                "METRICS_HOST {host} is not a loopback address: the listener for Prometheus is reachable there only with a token, so set METRICS_TOKEN_FILE \
                 (compose/metrics.yaml; docs/running-a-server.md, \"Metrics for Prometheus\")"
            )));
        }
        if tokens.events.is_some() && tokens.events == tokens.numbers {
            return Err(Wrong("EVENTS_TOKEN_FILE holds the token of METRICS_TOKEN_FILE: the events need one of their own (docs/events.md)".into()));
        }
        Ok(Self { at: Some(SocketAddr::new(host, port)), tokens })
    }

    /// Takes the port, if there is to be one.
    pub async fn listen(&self) -> io::Result<Option<TcpListener>> {
        let Some(at) = self.at else { return Ok(None) };
        let taken = TcpListener::bind(at).await;
        taken.map(Some).map_err(|error| io::Error::new(error.kind(), format!("cannot listen on {} port {} (METRICS_PORT): {error}", at.ip(), at.port())))
    }

    /// Begins with all of it.
    pub fn begin(self, kit: &Arc<Kit>, serving: &Serving, port: Option<TcpListener>) {
        let process = Process::watched(&kit.numbers);
        if let Some(port) = port {
            let (shows, tokens) = (Arc::clone(kit), Arc::new(self.tokens));
            let router = Router::new().fallback(move |request: Request| show(Arc::clone(&shows), Arc::clone(&tokens), request));
            serving.also(Door::Port(port), router);
        }
        if kit.events().is_some() {
            let keeps = Arc::clone(kit);
            kit.work.every("events.keep", Duration::from_secs(1), move || {
                let keeps = Arc::clone(&keeps);
                async move { with_events(keeps, |events| events.keep(false)).await }
            });
        }
        report(kit, process);
    }
}

async fn with_events<T: Send + 'static>(kit: Arc<Kit>, does: impl FnOnce(&tilee_events::Events) -> Result<T, tilee_events::Error> + Send + 'static) -> Answer<T> {
    let done = spawn_blocking(move || kit.events().map(does)).await.map_err(Refusal::broken)?;
    done.ok_or_else(|| Refusal::impossible("the events are read where there are none"))?.map_err(Refusal::broken)
}

/// Answers a monitoring program. Before anything else it is asked for its token, so nobody without one learns what is here.
async fn show(kit: Arc<Kit>, tokens: Arc<Tokens>, request: Request) -> Response {
    let (path, is_get) = (request.uri().path(), request.method() == Method::GET);
    let for_events = tokens.events.as_ref().filter(|_| path == "/events");
    let given = request.headers().get(header::AUTHORIZATION).and_then(|given| given.to_str().ok()).and_then(|given| given.strip_prefix("Bearer "));
    if for_events.or(tokens.numbers.as_ref()).is_some_and(|token| !given.is_some_and(|given| is_same(&hash(given), token))) {
        return closed((StatusCode::UNAUTHORIZED, [(header::WWW_AUTHENTICATE, "Bearer")]).into_response());
    }
    let answer = match path {
        "/events" if for_events.is_some() && is_get => events(kit, request.uri().query().unwrap_or_default()).await,
        "/events" if for_events.is_some() => {
            let refusal = Refusal::new(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed", "/events takes GET");
            refusal.header(header::ALLOW, HeaderValue::from_static("GET")).into_response()
        }
        "/metrics" if is_get || request.method() == Method::HEAD => {
            ([(header::CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")], for_prometheus(&kit.numbers.read())).into_response()
        }
        "/metrics" => (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "GET, HEAD")], "Method Not Allowed\n").into_response(),
        _ => (StatusCode::NOT_FOUND, "Not Found\n").into_response(),
    };
    closed(answer)
}

/// Nobody keeps an answer, or takes it for something else.
fn closed(mut answer: Response) -> Response {
    let headers = answer.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    answer
}

/// The events after the last one that the program had.
async fn events(kit: Arc<Kit>, query: &str) -> Response {
    let after = query.split('&').find_map(|asked| asked.strip_prefix("after="));
    let after = match after.map(|after| after.parse().ok().filter(|_| after.len() <= 18 && after.bytes().all(|byte| byte.is_ascii_digit()))) {
        Some(None) => return Refusal::invalid("invalid_after", "after is the \"next\" of the answer before").into_response(),
        after => after.flatten(),
    };
    match with_events(kit, move |events| events.after(after)).await {
        Ok(page) => axum::Json(page).into_response(),
        Err(_) => Refusal::new(StatusCode::SERVICE_UNAVAILABLE, "not_now", "the events cannot be read now").into_response(),
    }
}

/// The text that Prometheus reads (its format 0.0.4).
fn for_prometheus(readings: &[Reading]) -> String {
    let mut text = String::new();
    for Reading { name, about, values } in readings {
        let kind = match values.first() {
            Some((_, Value::Level(_))) => "gauge",
            Some((_, Value::Count(_))) => "counter",
            _ => "histogram",
        };
        _ = writeln!(text, "# HELP {name} {about}\n# TYPE {name} {kind}");
        for (labels, value) in values {
            let labels: Vec<String> = labels.iter().map(|(label, which)| format!("{label}=\"{which}\"")).collect();
            let all = if labels.is_empty() { String::new() } else { format!("{{{}}}", labels.join(",")) };
            _ = match value {
                Value::Level(level) => writeln!(text, "{name}{all} {level}"),
                Value::Count(count) => writeln!(text, "{name}{all} {count}"),
                Value::Times(times) => {
                    for (up_to, count) in times.up_to() {
                        let step = up_to.map_or("+Inf".to_owned(), |step| step.as_millis().to_string());
                        let labels = [labels.as_slice(), &[format!("le=\"{step}\"")]].concat().join(",");
                        _ = writeln!(text, "{name}_bucket{{{labels}}} {count}");
                    }
                    writeln!(text, "{name}_sum{all} {}\n{name}_count{all} {}", times.all.as_secs_f64() * 1000.0, times.count())
                }
            };
        }
    }
    text
}

/// Where the running hub writes its load, for the command.
const LOAD: &str = "load.json";
const WRITTEN_EVERY: Duration = Duration::from_secs(10);
/// One that is older was not written by a hub that runs.
const STALE: i64 = 30_000;
/// How long the load looks back for how long something takes.
const LOOKS_BACK: usize = 10;
/// What takes longer than this is felt by whoever waits for it.
const SLOW: Duration = Duration::from_millis(250);

#[derive(Deserialize, Serialize)]
struct Load {
    at: Time,
    lines: Vec<String>,
}

/// Writes the load down again and again, and into the log every hour and after a minute in which something was slow.
fn report(kit: &Arc<Kit>, process: Arc<Process>) {
    let begins = kit.numbers.read();
    let before = Arc::new(Mutex::new(Vec::from([begins])));
    let (writes, back) = (Arc::clone(kit), Arc::clone(&before));
    let writing = kit.work.every("load.write", WRITTEN_EVERY, move || {
        let kit = Arc::clone(&writes);
        let since = back.lock().unwrap_or_else(PoisonError::into_inner).first().cloned().unwrap_or_default();
        async move {
            let load = Load { at: kit.clock.now(), lines: in_words(&kit.numbers.read(), &since) };
            let (file, text) = (kit.settings.data_dir.join(LOAD), serde_json::to_vec(&load).map_err(Refusal::broken)?);
            spawn_blocking(move || tilee_disk::replace(&file, &text)).await.map_err(Refusal::broken)?.map_err(Refusal::broken)
        }
    });
    writing.soon();

    let looks = Arc::clone(kit);
    kit.work.every("load.minute", Duration::from_secs(60), move || {
        let now = looks.numbers.read();
        let mut before = before.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(last) = before.last() {
            for (what, times) in slow(&now, last) {
                looks.log.warn("load.slow", &[("what", &what), ("times", &times), ("over_ms", &SLOW.as_millis())]);
            }
        }
        before.push(now);
        if before.len() > LOOKS_BACK {
            before.remove(0);
        }
        async { Ok(()) }
    });

    let logs = Arc::clone(kit);
    kit.work.every("load.hour", Duration::from_secs(60 * 60), move || {
        let levels: Vec<_> = logs.numbers.read().iter().flat_map(levels).collect();
        let fields: Vec<_> = levels.iter().map(|(name, level)| (name.as_str(), level as &dyn std::fmt::Display)).collect();
        logs.log.info("load.hour", &fields);
        async { Ok(()) }
    });

    kit.work.stay(process.runs(kit.tuning.wait("load-watch", Duration::from_millis(50))));
}

/// What the levels of a number are called in the log, and how high they are.
fn levels(reading: &Reading) -> Vec<(String, f64)> {
    let name = reading.name.trim_start_matches("tilee_");
    let level = |(labels, value): &(_, Value)| {
        let Value::Level(level) = value else { return None };
        let labels: &Vec<(&str, &str)> = labels;
        Some((labels.iter().fold(name.to_owned(), |name, (_, which)| format!("{name}.{which}")), *level))
    };
    reading.values.iter().filter_map(level).collect()
}

/// How long something took since `before`, for each value that has times.
fn times_since<'a>(reading: &'a Reading, before: &'a [Reading]) -> impl Iterator<Item = (&'a [(&'static str, &'static str)], Spread)> {
    let was = before.iter().find(|was| was.name == reading.name);
    reading.values.iter().filter_map(move |(labels, value)| {
        let Value::Times(times) = value else { return None };
        let was = was.and_then(|was| was.values.iter().find(|(was, _)| was == labels));
        Some((labels.as_slice(), if let Some((_, Value::Times(was))) = was { times.since(was) } else { *times }))
    })
}

/// Of the times that say whether the hub keeps up: what took too long since `before`, and how often.
fn slow(now: &[Reading], before: &[Reading]) -> Vec<(String, u64)> {
    let of_hub = now.iter().filter(|reading| matches!(reading.name, "tilee_late_ms" | "tilee_storage_wait_ms"));
    let slow = of_hub.flat_map(|reading| {
        times_since(reading, before).map(|(labels, times)| (labels.iter().fold(reading.name.to_owned(), |name, (_, which)| format!("{name}.{which}")), times.over(SLOW)))
    });
    slow.filter(|(_, times)| *times > 0).collect()
}

/// A line for each number, as a person reads it.
fn in_words(now: &[Reading], before: &[Reading]) -> Vec<String> {
    let line = |reading: &Reading| {
        let which = |labels: &[(&str, &str)]| labels.iter().fold(String::new(), |all, (_, which)| all + which + " ");
        let mut values: Vec<String> = Vec::new();
        for (labels, value) in &reading.values {
            match value {
                Value::Level(level) => values.push(format!("{}{level}", which(labels))),
                Value::Count(count) => values.push(format!("{}{count}", which(labels))),
                Value::Times(_) => {}
            }
        }
        for (labels, times) in times_since(reading, before) {
            let within = |share| times.within(share).map_or("longer than a minute".to_owned(), |step| format!("within {} ms", step.as_millis()));
            values.push(match times.count() {
                0 => format!("{}none lately", which(labels)),
                count => format!("{}{count} lately, half {}, 99 of 100 {}, all {}", which(labels), within(0.5), within(0.99), within(1.0)),
            });
        }
        format!("{}: {}", reading.about.trim_end_matches('.'), values.join("; "))
    };
    now.iter().map(line).collect()
}

/// What an operator can ask about it on the server.
pub(crate) fn commands() -> Commands {
    Commands::new()
        .at(
            "load",
            "What the running hub wrote of its load in the last 10 seconds: what is open and what waits now, what it counted since it started, and how long things took in the last \
             10 minutes. Exit code 1 when it has not written it for 30 seconds.",
            load,
        )
        .at(
            "event-account <handle>",
            "What an account is called in the events that a monitoring program reads (docs/events.md), or, given that name (acc_...), whose it is.",
            event_account,
        )
}

async fn load(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let folder = &order.kit.settings.data_dir;
    let written = fs::read(folder.join(LOAD)).ok().and_then(|text| serde_json::from_slice(&text).ok());
    let Some(Load { at, lines }) = written else {
        let why = "it is not running, or not this hub's data";
        order.out(format!("The hub has not written its load in {} (it writes {LOAD} every {} seconds while it runs): {why}.", folder.display(), WRITTEN_EVERY.as_secs()));
        return Err(Failed::With(1));
    };
    let age = order.kit.clock.now().0.saturating_sub(at.0).max(0);
    let is_stale = age > STALE;
    let seconds = (age + 500) / 1000;
    order.out(if is_stale {
        format!("The hub's last load is {seconds} seconds old: the hub is not running, or has more to do than it can. As it was then:")
    } else {
        format!("The hub's load, {seconds} seconds ago:")
    });
    for line in lines {
        order.out(format!("  {line}"));
    }
    if is_stale { Err(Failed::With(1)) } else { Ok(()) }
}

/// Whoever reads the events knows accounts by these names alone.
async fn event_account(order: Order) -> Result<(), Failed> {
    let kit = Arc::clone(&order.kit);
    let called = move |id: &str| kit.events().map(|events| events.account(id)).ok_or_else(|| Failed::because("this server keeps no events (EVENTS_TOKEN_FILE; docs/events.md)"));
    let [named] = order.words()?;
    if !named.starts_with("acc_") {
        let name = called(&order.account().await?.id)?;
        order.out(name);
        return Ok(());
    }
    for listed in order.kit.look_at_all(|everyone| Ok(everyone.accounts()?)).await? {
        if called(&listed.account.id)? == named {
            order.out(listed.account.handle);
            return Ok(());
        }
    }
    Err(Failed::Because(format!("no account of this server is called {named} in the events: it may have been deleted since")))
}

#[cfg(test)]
mod tests {
    use tilee_kit::numbers::Numbers;

    use super::*;

    fn read(more: &[(&str, &str)]) -> Result<Monitoring, String> {
        Monitoring::read(&more.iter().copied().collect(), [4400, 4401]).map_err(|Wrong(why)| why)
    }

    fn token(folder: &tempfile::TempDir, name: &str, text: &str) -> String {
        let file = folder.path().join(name);
        fs::write(&file, text).unwrap();
        file.to_str().unwrap().to_owned()
    }

    #[test]
    fn there_is_a_port_when_it_is_set() {
        let at = |more: &[(&str, &str)]| read(more).unwrap().at.map(|at| at.to_string());
        assert_eq!(at(&[]), None);
        assert_eq!(at(&[("METRICS_PORT", "9464")]), Some("127.0.0.1:9464".into()));
        assert_eq!(at(&[("METRICS_PORT", "9464"), ("METRICS_HOST", "::1")]), Some("[::1]:9464".into()));
        for (setting, wrong) in
            [("METRICS_PORT", "abc"), ("METRICS_PORT", "70000"), ("METRICS_PORT", "0"), ("METRICS_PORT", "4401"), ("METRICS_HOST", "localhost"), ("METRICS_HOST", "127.0.0.1 bad")]
        {
            assert!(read(&[("METRICS_PORT", "9464"), (setting, wrong)]).err().unwrap().starts_with(setting));
        }
    }

    #[test]
    fn beyond_this_machine_it_needs_a_token() {
        let folder = tempfile::tempdir().unwrap();
        let good = token(&folder, "good", &format!("{}\r\n", "m".repeat(40)));
        for host in ["0.0.0.0", "::", "192.168.241.14", "fd00::1"] {
            let why = read(&[("METRICS_PORT", "9464"), ("METRICS_HOST", host)]).err().unwrap();
            assert!(why.contains("is not a loopback address") && why.contains("METRICS_TOKEN_FILE"), "{why}");
            assert!(read(&[("METRICS_PORT", "9464"), ("METRICS_HOST", host), ("METRICS_TOKEN_FILE", &good)]).is_ok());
        }
        let missing = folder.path().join("missing").to_str().unwrap().to_owned();
        for wrong in [token(&folder, "short", "too-short-a-token"), token(&folder, "spaced", &format!("{} {}", "a".repeat(20), "b".repeat(20))), missing] {
            let why = read(&[("METRICS_PORT", "9464"), ("METRICS_TOKEN_FILE", &wrong)]).err().unwrap();
            assert!(why.starts_with(&format!("METRICS_TOKEN_FILE {wrong} ")) && !why.contains("too-short") && !why.contains("aaaa"), "{why}");
        }
        assert!(read(&[("METRICS_TOKEN", "secret")]).err().unwrap().contains("never in the environment"));
        assert!(read(&[("METRICS_TOKEN_FILE", &good)]).err().unwrap().contains("without METRICS_PORT"));
        assert!(read(&[("EVENTS_TOKEN_FILE", &good)]).err().unwrap().contains("without METRICS_PORT"));
        assert!(read(&[("METRICS_PORT", "9464"), ("METRICS_TOKEN_FILE", &good), ("EVENTS_TOKEN_FILE", &good)]).err().unwrap().contains("one of their own"));
    }

    #[test]
    fn numbers_are_written_for_programs_and_for_people() {
        let numbers = Numbers::default();
        let open = Arc::new(3);
        numbers.of("bus", "board").level("tilee_open", "What is open.", &open, |open| f64::from(*open));
        let [_, refused] = ["taken", "refused"].map(|how| numbers.of("how", how).count("tilee_mails_total", "Mails."));
        let waits = numbers.of("storage", "accounts").times("tilee_storage_wait_ms", "How long it waited.");
        waits.took(Duration::from_millis(400));
        let before = numbers.read();
        refused.up();
        waits.took(Duration::from_millis(4));
        let now = numbers.read();

        let text = for_prometheus(&now);
        assert!(text.starts_with("# HELP tilee_open What is open.\n# TYPE tilee_open gauge\ntilee_open{bus=\"board\"} 3\n"), "{text}");
        assert!(text.contains("# TYPE tilee_mails_total counter\ntilee_mails_total{how=\"taken\"} 0\ntilee_mails_total{how=\"refused\"} 1\n"), "{text}");
        assert!(text.contains("# TYPE tilee_storage_wait_ms histogram\ntilee_storage_wait_ms_bucket{storage=\"accounts\",le=\"1\"} 0\n"), "{text}");
        assert!(text.contains("le=\"5\"} 1\n") && text.contains("le=\"250\"} 1\n") && text.contains("le=\"500\"} 2\n"), "{text}");
        assert!(text.ends_with("le=\"+Inf\"} 2\ntilee_storage_wait_ms_sum{storage=\"accounts\"} 404\ntilee_storage_wait_ms_count{storage=\"accounts\"} 2\n"), "{text}");

        let words = ["What is open: board 3", "Mails: taken 0; refused 1", "How long it waited: accounts 1 lately, half within 5 ms, 99 of 100 within 5 ms, all within 5 ms"];
        assert_eq!(in_words(&now, &before), words);
        assert_eq!(slow(&now, &before), []);
        assert_eq!(slow(&now, &[]), [("tilee_storage_wait_ms.accounts".to_owned(), 1)]);
        assert_eq!(levels(&now[0]), [("open.board".to_owned(), 3.0)]);
    }
}
