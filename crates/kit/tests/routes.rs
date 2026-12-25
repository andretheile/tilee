//! Who gets in at a route, as a request meets it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::State;
use axum::http::request::Builder;
use axum::http::{HeaderValue, Request, StatusCode, header};
use axum::response::Response;
use axum::routing::{delete, get, put};
use serde::{Deserialize, Serialize};
use tempfile::TempDir;
use tilee_kit::clients::Client;
use tilee_kit::settings::Env;
use tilee_kit::{Answer, Asks, By, Caller, Clock, Confirmed, Inside, Kit, Log, Password, Place, Record, Refusal, Routes, Run, RunKind, Sent, Token, Tuning, Who, secrets};
use tower_service::Service as _;

const PAGE: &str = "https://tilee.example";

struct Hub {
    kit: Arc<Kit>,
    router: Router,
    log: Arc<Mutex<Vec<String>>>,
    _data: TempDir,
}

/// Says who asks.
async fn who(caller: Option<Caller>) -> String {
    let Some(Caller { account, by, .. }) = caller else { return "nobody".to_owned() };
    match by {
        By::Session { person, .. } if person != account => format!("{person} as {account}"),
        By::Run(Run { id, .. }) => format!("{account}'s run {id}"),
        By::Local => "the one here".to_owned(),
        _ => account.to_string(),
    }
}

async fn broken() -> Answer<()> {
    Err(std::io::Error::other("the disk is full").into())
}

async fn panics() {
    panic!("made up by this test");
}

async fn reads(sent: Sent) -> Answer<String> {
    sent.json(100).await
}

fn hub(mode: &str) -> Hub {
    let data = tempfile::tempdir().unwrap();
    let log = Arc::new(Mutex::new(Vec::new()));
    let lines = Arc::clone(&log);
    let env: Env = [("MODE", mode), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", PAGE), ("EVENTS_TOKEN_FILE", "x"), ("ADMINS", "anna")].into_iter().collect();
    let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(move |line| lines.lock().unwrap().push(line)))).unwrap();
    let all = || get(who).put(who);
    let routes = Routes::new()
        .at("/api/data/{tile}", Who::PERSON | Who::WORKSPACE | Who::CONNECTOR | Who::READING_APP | Who::WRITING_APP, all())
        .at("/api/now-note", Who::PERSON | Who::READING_APP, all())
        .at("/api/mine", Who::PERSON, all())
        .at("/api/mine", Who::ANYBODY, delete(who))
        .at("/api/admin/people", Who::OPERATOR, all())
        .at("/api/workspace/refresh", Who::WORKSPACE, all())
        .at("/api/connector/tiles", Who::CONNECTOR, all())
        .at("/api/pages/{page}", Who::STRANGERS, all())
        .at("/api/session", Who::ANYBODY, all())
        .at("/api/push/{address}", Who::STRANGE_SERVICE, all())
        .at("/api/publish/{tile}", Who::SOURCE, put(who))
        .at("/p/{link}", Who::STRANGERS, get(who))
        .at("/api/broken", Who::ANYBODY, get(broken).post(panics).put(reads));
    let of = |account: &str, by| Ok(Caller::new(account, by, |_| Ok(true)));
    let tokens = Routes::new()
        .takes("bw_", move |Token { secret, route }| async move {
            let by = By::Workspace { token: secret.as_str().into() };
            match secret.as_str() {
                "bw_anna" => of("anna", by),
                "bw_leaving" if route.has(Who::LEAVING_WORKSPACE) => of("leaving", by),
                _ => Err(Refusal::unknown("invalid_token", "no")),
            }
        })
        .takes("bc_", move |_| async move { of("anna", By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }) })
        .takes("br_", move |Token { secret, .. }| async move {
            let kind = if secret == "br_builder" { RunKind::Builder } else { RunKind::Assistant };
            of("anna", By::Run(Run { id: "r1".into(), kind }))
        });
    let rest = Routes::new().at("/api/workspace/bye", Who::LEAVING_WORKSPACE, all()).otherwise(Who::ANYBODY, async || "the page");
    let router = routes.and(tokens).and(rest).serve(&kit);
    Hub { kit, router, log, _data: data }
}

impl Hub {
    /// Anna, who manages the page account `club`, and whose session is `annas`.
    async fn with_anna(self) -> Self {
        let made = self.kit.change_all(|everyone| {
            let session = secrets::hash("annas");
            everyone.db().execute_batch(&format!(
                "INSERT INTO users (id, handle, name, password, created_at, kind) VALUES
                   ('anna', 'anna', 'Anna', '', '2026-01-01T00:00:00.000Z', 'person'), ('club', 'club', 'Club', '', '2026-01-01T00:00:00.000Z', 'page');
                 INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'anna', '2026-01-01T00:00:00.000Z');
                 INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('{session}', 'anna', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');"
            ))?;
            Ok(())
        });
        made.await.unwrap();
        self
    }

    /// The status, and the body, of which a refusal's code is enough.
    async fn asks(&self, request: Builder) -> (u16, String) {
        let response = self.answers(request).await;
        let status = response.status().as_u16();
        let body = to_bytes(response.into_body(), 10_000).await.unwrap();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let code = serde_json::from_str::<serde_json::Value>(&body).ok().and_then(|body| Some(body["error"]["code"].as_str()?.to_owned()));
        (status, code.unwrap_or(body))
    }

    async fn answers(&self, request: Builder) -> Response {
        self.router.clone().call(request.body(Body::empty()).unwrap()).await.unwrap()
    }
}

fn request(method: &str, path: &str) -> Builder {
    Request::builder().method(method).uri(path)
}

fn with_token(method: &str, path: &str, token: &str) -> Builder {
    request(method, path).header(header::AUTHORIZATION, format!("Bearer {token}"))
}

fn as_anna(method: &str, path: &str) -> Builder {
    request(method, path).header(header::COOKIE, "a=b; __Host-board_session=annas")
}

fn is(status: u16, body: &str) -> (u16, String) {
    (status, body.to_owned())
}

#[tokio::test]
async fn a_session_is_a_person_and_whom_they_act_for() {
    let hub = hub("server").with_anna().await;
    assert_eq!(hub.asks(request("GET", "/api/mine")).await, is(401, "not_signed_in"));
    assert_eq!(hub.asks(request("GET", "/api/mine").header(header::COOKIE, "__Host-board_session=guessed")).await, is(401, "not_signed_in"));
    assert_eq!(hub.asks(request("GET", "/api/mine").header(header::COOKIE, "board_session=annas")).await, is(401, "not_signed_in"));
    assert_eq!(hub.asks(as_anna("GET", "/api/mine")).await, is(200, "anna"));
    for path in ["/api/pages/x", "/api/session"] {
        assert_eq!((hub.asks(as_anna("GET", path)).await, hub.asks(request("GET", path)).await), (is(200, "anna"), is(200, "nobody")));
    }
    // What is judged by what it sends does not even see the cookie.
    assert_eq!(hub.asks(as_anna("PUT", "/api/push/x")).await, is(200, "nobody"));

    // Only its own page may change something with it.
    assert_eq!(hub.asks(as_anna("PUT", "/api/mine").header(header::ORIGIN, PAGE)).await, is(200, "anna"));
    assert_eq!(hub.asks(as_anna("PUT", "/api/mine").header(header::ORIGIN, "https://other.example")).await, is(403, "forbidden_origin"));
    assert_eq!(hub.asks(as_anna("PUT", "/api/mine")).await, is(403, "forbidden_origin"));
    assert_eq!(hub.asks(request("PUT", "/api/session").header(header::ORIGIN, "null")).await, is(403, "forbidden_origin"));
    assert_eq!(hub.asks(as_anna("GET", "/api/mine").header(header::ORIGIN, "https://other.example")).await, is(200, "anna"));

    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE sessions SET acting_as = 'club'", [])?)).await.unwrap();
    assert_eq!(hub.asks(as_anna("GET", "/api/mine")).await, is(200, "anna as club"));

    // A browser keeps a session as long again, but is not told so with every request.
    let cookie = async || hub.answers(as_anna("GET", "/api/mine")).await.headers().get(header::SET_COOKIE).cloned();
    assert_eq!(cookie().await, None);
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("UPDATE sessions SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 hours')", [])?)).await.unwrap();
    assert!(cookie().await.unwrap().to_str().unwrap().starts_with("__Host-board_session=annas; Max-Age=2592000;"));
    assert_eq!(cookie().await, None);
}

#[tokio::test]
async fn whoever_runs_the_server_is_that_in_a_browser() {
    let hub = hub("server").with_anna().await;
    let people = "/api/admin/people";
    assert_eq!(hub.asks(request("GET", people)).await, is(401, "not_signed_in"));
    assert_eq!(hub.asks(with_token("GET", people, "bw_anna")).await, is(403, "token_not_allowed"));
    assert_eq!(hub.asks(as_anna("GET", people)).await, is(200, "anna"));
    assert_eq!(hub.asks(as_anna("PUT", people)).await, is(403, "forbidden_origin"));
    // Also while they act for a page account. That itself is none, whatever its handle.
    let change = async |sql: &'static str| hub.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(sql)?)).await.unwrap();
    change("UPDATE sessions SET acting_as = 'club'").await;
    assert_eq!(hub.asks(as_anna("GET", people)).await, is(200, "anna as club"));
    change("UPDATE users SET handle = 'bella' WHERE id = 'anna'; UPDATE users SET handle = 'anna' WHERE id = 'club'").await;
    assert_eq!(hub.asks(as_anna("GET", people)).await, is(403, "not_admin"));
}

#[tokio::test]
async fn a_token_opens_what_it_is_for() {
    let hub = hub("server").with_anna().await;
    for (method, path, token, status, body) in [
        ("GET", "/api/data/todo", "bw_anna", 200, "anna"),
        ("PUT", "/api/workspace/refresh", "bw_anna", 200, "anna"),
        ("GET", "/api/mine", "bw_anna", 403, "token_not_allowed"),
        ("GET", "/api/connector/tiles", "bw_anna", 403, "token_required"),
        ("GET", "/api/workspace/nothing", "bw_anna", 404, "not_found"),
        ("GET", "/api/data/todo", "bw_other", 401, "invalid_token"),
        ("GET", "/api/data/todo", "what", 401, "invalid_token"),
        ("GET", "/api/data/todo", "", 401, "invalid_token"),
        ("GET", "/api/data/todo", "bw_leaving", 401, "invalid_token"),
        ("GET", "/api/workspace/bye", "bw_leaving", 200, "leaving"),
        ("GET", "/api/workspace/bye", "bw_anna", 200, "anna"),
        ("PUT", "/api/data/todo", "bc_1", 200, "anna"),
        ("GET", "/api/connector/tiles", "bc_1", 200, "anna"),
        ("GET", "/api/workspace/refresh", "bc_1", 403, "token_not_allowed"),
        // What a run may use is in a table of its own.
        ("PUT", "/api/data/todo", "br_builder", 200, "anna's run r1"),
        ("PUT", "/api/now-note", "br_builder", 403, "token_not_allowed"),
        ("PUT", "/api/now-note", "br_chat", 200, "anna's run r1"),
        ("GET", "/api/mine", "br_chat", 403, "token_not_allowed"),
        // It hears that before it hears that nothing is there.
        ("PATCH", "/api/mine", "br_chat", 403, "token_not_allowed"),
        ("GET", "/api/nothing", "br_chat", 403, "token_not_allowed"),
        ("PATCH", "/api/mine", "bw_anna", 403, "token_not_allowed"),
        ("PATCH", "/api/workspace/refresh", "bw_anna", 404, "not_found"),
        // Nothing that needs no sign-in takes one, valid or not.
        ("GET", "/api/pages/x", "bw_anna", 403, "token_not_allowed"),
        ("PUT", "/api/push/x", "br_gone", 403, "token_not_allowed"),
        ("GET", "/api/session", "bc_1", 403, "token_not_allowed"),
        ("PUT", "/api/push/x", "their-own", 200, "nobody"),
        ("GET", "/api/pages/x", "bw_", 200, "nobody"),
        ("GET", "/", "bw_anna", 403, "token_not_allowed"),
    ] {
        assert_eq!(hub.asks(with_token(method, path, token)).await, is(status, body), "{method} {path} {token}");
        let beside_a_session = with_token(method, path, token).header(header::COOKIE, "__Host-board_session=annas").header(header::ORIGIN, PAGE);
        assert_eq!(hub.asks(beside_a_session).await.0, status, "{method} {path} {token}");
    }
    assert_eq!(hub.asks(request("GET", "/api/workspace/refresh")).await, is(401, "token_required"));
    assert_eq!(hub.asks(request("GET", "/api/connector/tiles")).await, is(401, "token_required"));
    assert_eq!(hub.asks(as_anna("GET", "/api/workspace/refresh")).await, is(403, "token_required"));
    assert_eq!(hub.asks(request("PUT", "/api/push/x").header(header::AUTHORIZATION, "Signature key=bw_anna")).await, is(403, "token_not_allowed"));
}

#[tokio::test]
async fn a_sources_token_opens_its_own_routes_alone() {
    let hub = hub("server");
    let token = format!("bs_{}", "a".repeat(43));
    assert_eq!(hub.asks(with_token("PUT", "/api/publish/todo", &token)).await, is(200, "nobody"));
    for path in ["/api/pages/x", "/api/data/todo", "/api/push/x", "/api/nothing", "/"] {
        assert_eq!(hub.asks(with_token("PUT", path, &token)).await, is(403, "token_not_allowed"), "{path}");
    }
    // Nor does it find out which methods they have.
    for path in ["/api/publish/todo", "/api/data/todo", "/p/x"] {
        assert_eq!(hub.asks(with_token("DELETE", path, &token)).await, is(403, "token_not_allowed"), "{path}");
    }
    // Something else that merely begins like one is a service's own.
    assert_eq!(hub.asks(with_token("PUT", "/api/push/x", "bs_ours")).await, is(200, "nobody"));
}

#[tokio::test]
async fn an_app_may_do_what_the_person_let_it() {
    let hub = hub("server");
    let app = |method, path, scopes: &[&str]| {
        let scopes = scopes.iter().map(|&scope| scope.to_owned()).collect();
        request(method, path).extension(Inside(Caller::new("anna", By::App { scopes }, |_| Ok(true))))
    };
    assert_eq!(hub.asks(app("GET", "/api/data/todo", &["board:read"])).await, is(200, "anna"));
    assert_eq!(hub.asks(app("PUT", "/api/data/todo", &["board:read"])).await, is(403, "insufficient_scope"));
    assert_eq!(hub.asks(app("PUT", "/api/data/todo", &["board:read", "board:write"])).await, is(200, "anna"));
    assert_eq!(hub.asks(app("PUT", "/api/now-note", &["board:write"])).await, is(403, "token_not_allowed"));
    assert_eq!(hub.asks(app("GET", "/api/mine", &["board:read"])).await, is(403, "token_not_allowed"));
}

#[tokio::test]
async fn says_that_nothing_is_there_to_who_is_signed_in() {
    let hub = hub("server").with_anna().await;
    assert_eq!(hub.asks(request("GET", "/api/nothing")).await, is(401, "not_signed_in"));
    assert_eq!(hub.asks(as_anna("GET", "/api/nothing")).await, is(404, "not_found"));
    assert_eq!(hub.asks(as_anna("POST", "/api/mine").header(header::ORIGIN, PAGE)).await, is(404, "not_found"));
    assert_eq!(hub.asks(request("PATCH", "/api/now-note")).await, is(401, "not_signed_in"));
    // A path that they may use otherwise is no secret to strangers.
    assert_eq!(hub.asks(request("DELETE", "/api/mine")).await, is(200, "nobody"));
    for open in ["/api/mine", "/api/pages/x", "/api/push/x", "/api/session", "/p/x"] {
        assert_eq!(hub.asks(request("PATCH", open)).await, is(404, "not_found"), "{open}");
    }
    assert_eq!((hub.asks(request("GET", "/")).await, hub.asks(request("GET", "/anna")).await), (is(200, "the page"), is(200, "the page")));
    let response = hub.answers(as_anna("GET", "/api/nothing")).await;
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let body = to_bytes(response.into_body(), 1000).await.unwrap();
    assert_eq!(body, r#"{"error":{"code":"not_found","message":"no endpoint GET /api/nothing"}}"#);
}

#[tokio::test]
async fn strangers_ask_in_measure() {
    let hub = hub("server");
    let from = |address: [u8; 4], path| request("GET", path).extension(Client::from(std::net::Ipv4Addr::from(address)));
    for n in 0..120 {
        assert_eq!(hub.asks(from([192, 0, 2, 1], if n % 2 == 0 { "/api/pages/x" } else { "/api/push/x" })).await.0, 200);
    }
    let response = hub.answers(from([192, 0, 2, 1], "/api/pages/x")).await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let headers = response.headers();
    assert!(headers.contains_key(header::RETRY_AFTER) && headers["x-robots-tag"] == "noindex, nofollow" && headers[header::CACHE_CONTROL] == "no-store");
    assert_eq!((hub.asks(from([192, 0, 2, 2], "/api/pages/x")).await.0, hub.asks(from([192, 0, 2, 1], "/api/session")).await.0), (200, 200));
}

#[tokio::test]
async fn what_breaks_is_logged_with_its_route_and_not_said() {
    let hub = hub("server");
    assert_eq!(hub.asks(request("GET", "/api/broken")).await, is(500, "internal_error"));
    assert_eq!(hub.asks(request("POST", "/api/broken")).await, is(500, "internal_error"));
    assert_eq!(hub.asks(request("PUT", "/api/broken")).await, is(400, "invalid_json"));
    let log = hub.log.lock().unwrap();
    assert!(log[0].ends_with(r#"warn  request-failed method=GET route=/api/broken error="the disk is full""#), "{log:?}");
    assert!(log[1].ends_with(r#"warn  request-failed method=POST route=/api/broken error="the route panicked""#), "{log:?}");
}

#[tokio::test]
async fn a_hub_without_accounts_has_one_user() {
    let hub = hub("local");
    for path in ["/api/mine", "/api/workspace/refresh", "/api/pages/x"] {
        assert_eq!(hub.asks(with_token("PUT", path, "anything")).await, is(200, "the one here"));
    }
    assert_eq!(hub.asks(request("PUT", "/api/mine").header(header::ORIGIN, "https://other.example")).await, is(403, "forbidden_origin"));
    let there = hub.kit.look_at_all(|everyone| Ok(everyone.account("local")?.map(|account| account.handle))).await.unwrap();
    assert_eq!(there.as_deref(), Some("local"));
}

#[derive(Deserialize, Serialize)]
struct Wish(String);

impl Record for Wish {
    const KIND: &'static str = "wish";

    fn id(&self) -> &str {
        &self.0
    }
}

#[tokio::test]
async fn a_change_is_made_only_with_the_right_to_it() {
    let hub = hub("server").with_anna().await;
    let kit = &hub.kit;
    let holds = Arc::new(AtomicBool::new(true));
    let still = Arc::clone(&holds);
    let caller = Caller::new("anna", By::Workspace { token: "t".into() }, move |_| Ok(still.load(Ordering::SeqCst)));
    let writes = async || {
        let write = kit.change_as(&caller, |own| {
            own.put(&Wish("tea".into()))?;
            Ok(())
        });
        write.await
    };
    writes().await.unwrap();
    holds.store(false, Ordering::SeqCst);
    assert_eq!(writes().await.unwrap_err().code(), "invalid_token");
    // What refuses changes nothing.
    let refused = kit.change("anna", |own| {
        own.put(&Wish("coffee".into()))?;
        Err::<(), _>(Refusal::conflict("not_now", "made up by this test"))
    });
    assert_eq!(refused.await.unwrap_err().code(), "not_now");
    let wishes = kit.look("anna", |own| Ok(own.all::<Wish>()?)).await.unwrap();
    assert_eq!(wishes.iter().map(Record::id).collect::<Vec<_>>(), ["tea"]);
    kit.close().await;
}

#[derive(Deserialize)]
struct Door {
    #[serde(default)]
    password: Password,
}

async fn open(State(kit): State<Arc<Kit>>, asks: Asks, sent: Sent) -> Answer<(Confirmed, &'static str)> {
    let door: Door = sent.json(100).await?;
    Ok((kit.confirm(asks, door.password, Place::Connectors).await?, "open"))
}

#[tokio::test]
async fn a_person_shows_that_it_is_them() {
    let routes = |hub: &Hub| Routes::new().at("/api/door", Who::PERSON, put(open).with_state(Arc::clone(&hub.kit))).serve(&hub.kit);
    let mut hub = hub("server").with_anna().await;
    hub.router = routes(&hub);
    let opens = |body: &str| as_anna("PUT", "/api/door").header(header::ORIGIN, PAGE).body(Body::from(body.to_owned())).unwrap();
    assert_eq!(hub.router.clone().call(opens(r#"{"password":"right"}"#)).await.unwrap().status(), StatusCode::INTERNAL_SERVER_ERROR);

    hub.kit.confirms_with(|asks: Asks, password: Password, place| async move {
        assert_eq!((asks.caller.person().map(AsRef::as_ref), place), (Some("anna"), Place::Connectors));
        match password.as_str() {
            Some("right") => Ok(Confirmed::with(HeaderValue::from_static("used=; Max-Age=0"))),
            Some(_) => Err(Refusal::unknown("bad_credentials", "the password is wrong")),
            None => Err(Refusal::invalid("password_required", "enter your current password to continue")),
        }
    });
    for (body, status) in [(r#"{"password":"right"}"#, 200), (r#"{"password":"wrong"}"#, 401), (r#"{"password":""}"#, 400), (r#"{"password":7}"#, 400), ("{}", 400)] {
        let response = hub.router.clone().call(opens(body)).await.unwrap();
        assert_eq!(response.status().as_u16(), status, "{body}");
        assert_eq!(response.headers().contains_key(header::SET_COOKIE), status == 200, "{body}");
    }

    let mut alone = self::hub("local");
    alone.router = routes(&alone);
    let request = request("PUT", "/api/door").body(Body::from("{}")).unwrap();
    assert_eq!(alone.router.clone().call(request).await.unwrap().status(), StatusCode::NOT_FOUND);
}
