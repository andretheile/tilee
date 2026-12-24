//! Workspaces on the server's machines: provisioners connect to the hub's socket, are given jobs and say how those go.

use std::os::unix::fs::PermissionsExt as _;
use std::path::PathBuf;

use axum::body::{Body, to_bytes};
use axum::http::{Request, header};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use tilee_kit::settings::Env;
use tilee_kit::{Clock, Kit, Log, Tuning, secrets};
use tokio::net::{UnixListener, UnixStream};

use crate::hub::{Hub, Reader, TIME, answer, hub, ok, refused, without_mail};

const JOBS: &str = "/api/provisioner/jobs";
const INVENTORY: &str = "/api/provisioner/inventory";
const COMMAND: &str = "/api/provisioner/admin";

/// The provisioner of one machine. As the real one does, it has the newest copy of a job.
struct Provisioner {
    socket: PathBuf,
    machine: &'static str,
    token: String,
    line: Option<Reader>,
}

async fn asks(socket: &PathBuf, request: Request<Body>) -> (u16, Body) {
    let (mut sends, connection) = http1::handshake(TokioIo::new(UnixStream::connect(socket).await.unwrap())).await.unwrap();
    tokio::spawn(connection);
    let answered = sends.send_request(request).await.unwrap();
    (answered.status().as_u16(), Body::new(answered.into_body()))
}

impl Provisioner {
    async fn new(hub: &Hub, machine: &'static str) -> Self {
        let token = hub.change("anna", move |workspaces, everyone, _| workspaces.let_in(everyone, machine)).await.unwrap();
        Self { socket: hub.socket(), machine, token, line: None }
    }

    /// One that is connected.
    async fn at(hub: &Hub, machine: &'static str) -> Self {
        let mut provisioner = Self::new(hub, machine).await;
        provisioner.connects(hub).await;
        provisioner
    }

    async fn connects(&mut self, hub: &Hub) {
        let (status, body) = self.sends("GET", JOBS, Body::empty()).await;
        assert_eq!(status, 200);
        let mut reader = Reader(body);
        assert!(reader.frame().await.unwrap().contains(": connected"));
        hub.ask(|_| ()).await;
        self.line = Some(reader);
    }

    async fn leaves(&mut self, hub: &Hub) {
        self.line = None;
        // The hub notices it on its own thread.
        for _ in 0..200 {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            let machine = self.machine;
            let left = hub.change("anna", move |workspaces, everyone, _| workspaces.forget_machine(everyone, machine).map(|()| true).or(Ok(false)));
            if left.await.unwrap() {
                return;
            }
        }
        panic!("{} is still there", self.machine);
    }

    async fn sends(&self, method: &str, path: &str, body: impl Into<Body>) -> (u16, Body) {
        let request = Request::builder().method(method).uri(path).header(header::HOST, "hub").header(header::AUTHORIZATION, format!("Bearer {}", self.token));
        asks(&self.socket, request.body(body.into()).unwrap()).await
    }

    async fn says(&self, method: &str, path: &str, body: impl Into<Body>) -> (u16, String) {
        let (status, body) = self.sends(method, path, body).await;
        answer(status, &to_bytes(body, 100_000).await.unwrap())
    }

    /// The next job that it is given.
    async fn job(&mut self) -> Value {
        self.line.as_mut().unwrap().hears("job").await
    }

    async fn is_idle(&mut self) -> bool {
        self.line.as_mut().unwrap().is_quiet().await
    }

    async fn reports(&self, job: &Value, what: Value) -> (u16, String) {
        self.says("POST", &format!("{JOBS}/{}/events", job["id"].as_str().unwrap()), what.to_string()).await
    }

    /// Accepts a job, with the token that it came with.
    async fn accepts(&self, job: &Value) -> (u16, String) {
        let named = job["token"].as_str().map(|token| secrets::hash(token)[..16].to_owned());
        self.reports(job, named.map_or(json!({ "step": "accepted" }), |token| json!({ "step": "accepted", "token": token }))).await
    }

    /// Accepts the next job, and says how it ended.
    async fn does(&mut self, end: Value) -> Value {
        let job = self.job().await;
        assert_eq!(self.accepts(&job).await, ok());
        assert_eq!(self.reports(&job, end).await, ok());
        job
    }

    /// Has these workspaces, and places for so many.
    async fn has(&self, handles: &[&str], places: usize, memory: &str) {
        let workspaces: Vec<_> =
            handles.iter().map(|handle| json!({ "handle": handle, "running": true, "managed": true, "memory": "1536m", "deleteAt": null, "sleep": true })).collect();
        let capacity = json!({ "maxWorkspaces": places, "workspaces": handles.len(), "memoryBudget": memory, "memoryCommitted": 0 });
        assert_eq!(self.says("PUT", INVENTORY, json!({ "machine": self.machine, "workspaces": workspaces, "capacity": capacity }).to_string()).await, ok());
    }
}

fn well() -> Value {
    json!({ "done": true, "ok": true, "message": "made", "image": "board-workspace:latest" })
}

fn failed(code: &str) -> Value {
    json!({ "done": true, "ok": false, "code": code, "message": format!("what went wrong: {code}") })
}

/// The mail to whoever runs the server, when a workspace could not be made.
fn not_made(handle: &str, code: &str, message: &str) -> [String; 3] {
    [
        "ops@example.org".to_owned(),
        format!("Tilee: the workspace of @{handle} could not be made"),
        format!("{code} {message} Try again in Settings, Accounts, or on the server with provision {handle}."),
    ]
}

/// The mail to Anna, who waited.
fn is_ready() -> [String; 3] {
    ["anna@example.org", "Your Tilee board is ready", "Your workspace on Tilee is ready now. Sign in at https://tilee.example to connect your AI and start."].map(str::to_owned)
}

impl Hub {
    async fn make(&self, account: &'static str) {
        self.change(account, |workspaces, everyone, account| workspaces.make(everyone, account)).await.unwrap();
    }

    async fn setup(&self, account: &'static str) -> Value {
        json!(self.change(account, |workspaces, everyone, account| workspaces.setup(everyone, account)).await.unwrap())
    }

    /// How that is in a word, with the step.
    async fn is(&self, account: &'static str) -> String {
        let setup = self.setup(account).await;
        setup["step"].as_str().map_or_else(|| setup["state"].as_str().unwrap().to_owned(), |step| format!("{} {step}", setup["state"].as_str().unwrap()))
    }

    /// More accounts whose workspaces the server makes.
    async fn with(self, accounts: &[&str]) -> Self {
        for account in accounts {
            self.sql(&format!("INSERT INTO users (id, handle, name, password, created_at, workspace_mode) VALUES ('{account}', '{account}', '', '', '{TIME}', 'provisioned')"))
                .await;
        }
        self
    }

    /// Without the workspaces that somebody made by hand.
    async fn new() -> Self {
        let hub = hub().await;
        hub.sql("DELETE FROM workspace_tokens WHERE user_id = 'anna'").await;
        hub
    }
}

#[tokio::test]
async fn a_workspace_is_made_and_its_runner_comes() {
    let hub = Hub::new().await;
    assert_eq!(hub.setup("anna").await, json!({ "state": "none", "step": null, "requestedAt": null, "since": TIME, "message": null }));
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    let job = provisioner.job().await;
    let token = job["token"].as_str().unwrap();
    assert_eq!((&job["type"], &job["handle"], job.as_object().unwrap().len()), (&json!("create"), &json!("anna"), 4), "{job}");
    assert!(job["id"].as_str().unwrap().starts_with("pj_") && token.starts_with("bw_") && token.len() == 46);
    assert_eq!(hub.is("anna").await, "queued");

    hub.kit.clock.move_by(1000);
    assert_eq!(provisioner.accepts(&job).await, ok());
    let later = "2026-06-01T12:00:01.000Z";
    assert_eq!(hub.setup("anna").await, json!({ "state": "making", "step": "accepted", "requestedAt": TIME, "since": later, "message": null }));
    for step in ["network", "volumes", "prepare", "start"] {
        assert_eq!(provisioner.reports(&job, json!({ "step": step })).await, ok());
        assert_eq!(hub.is("anna").await, format!("making {step}"));
    }
    assert_eq!(hub.news().await, ["anna trusted"], "it has a token");
    assert_eq!(provisioner.reports(&job, well()).await, ok());
    assert_eq!((hub.is("anna").await, hub.news().await), ("starting".to_owned(), vec!["anna trusted".to_owned()]), "the provisioner makes no others than with separate users");
    let _runner = hub.connects(token, "").await.unwrap();
    assert_eq!((hub.is("anna").await, hub.news().await), ("ready".to_owned(), vec!["anna arrived for the first time".to_owned()]));
    assert!(hub.mails().await.is_empty(), "nobody is written to when it goes as it should");
    assert_eq!(provisioner.reports(&job, well()).await, refused(409, "job_ended"));
}

#[tokio::test]
async fn a_runner_may_be_there_before_its_provisioner_says_so() {
    let hub = Hub::new().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    let job = provisioner.job().await;
    provisioner.accepts(&job).await;
    let _runner = hub.connects(job["token"].as_str().unwrap(), "").await.unwrap();
    assert_eq!(hub.is("anna").await, "making accepted");
    provisioner.reports(&job, well()).await;
    assert_eq!(hub.is("anna").await, "ready");
}

#[tokio::test]
async fn jobs_wait_for_a_provisioner_and_come_with_a_new_token_each_time() {
    let hub = Hub::new().await.with(&["carl"]).await;
    hub.make("carl").await;
    hub.kit.clock.move_by(1);
    hub.make("anna").await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let (carls, annas) = (provisioner.job().await, provisioner.job().await);
    assert_eq!((&carls["handle"], &annas["handle"]), (&json!("carl"), &json!("anna")), "the oldest first");
    assert_eq!(provisioner.accepts(&carls).await, ok());
    assert_eq!(provisioner.reports(&annas, json!({ "held": true, "until": "2026-06-02T00:00:00.000Z" })).await, ok());
    assert_eq!(hub.is("anna").await, "queued");

    // A new line takes the place of the old one. What is accepted goes on with the token that it has.
    let old = provisioner.line.take().unwrap();
    provisioner.connects(&hub).await;
    assert!(old.ends().await);
    let again = provisioner.job().await;
    assert_eq!((&again["id"], again["token"] == annas["token"]), (&annas["id"], false));
    assert!(provisioner.is_idle().await);
    assert_eq!(hub.connects(annas["token"].as_str().unwrap(), "").await.err(), Some(401));
    assert_eq!(provisioner.accepts(&annas).await, refused(409, "stale_token"), "the older copy");
    assert_eq!(provisioner.accepts(&again).await, ok());
    assert_eq!(provisioner.reports(&carls, well()).await, ok());
    assert!(hub.connects(carls["token"].as_str().unwrap(), "").await.is_ok());
}

#[tokio::test]
async fn only_a_machine_with_its_token_gets_in() {
    let hub = hub().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let without = Request::get(JOBS).header(header::HOST, "hub").body(Body::empty()).unwrap();
    let (status, body) = asks(&hub.socket(), without).await;
    assert_eq!(answer(status, &to_bytes(body, 1000).await.unwrap()), refused(401, "token_required"));
    for token in ["bw_anna", "bp_somebody", ""] {
        let stranger = Provisioner { socket: hub.socket(), machine: "main", token: token.to_owned(), line: None };
        for (method, path) in [("GET", JOBS), ("POST", "/api/provisioner/jobs/pj_x/events"), ("PUT", INVENTORY), ("POST", COMMAND)] {
            assert_eq!(stranger.says(method, path, "{}").await, refused(401, "invalid_token"), "{token} {path}");
        }
    }
    for (method, path) in [("GET", "/"), ("GET", "/api/health"), ("GET", "/api/provisioner"), ("POST", JOBS), ("GET", INVENTORY)] {
        assert_eq!(provisioner.says(method, path, "").await, refused(404, "not_found"), "{method} {path}");
    }
    // On the hub's ports there is nothing of it.
    assert_eq!(hub.posts(&provisioner.token, "provisioner", "{}").await, refused(401, "invalid_token"));

    let line = provisioner.line.take().unwrap();
    let new = Provisioner::new(&hub, "main").await;
    assert!(line.ends().await, "another token ends the line of the one before");
    assert_eq!(provisioner.says("GET", JOBS, "").await, refused(401, "invalid_token"));
    assert_eq!(new.sends("GET", JOBS, Body::empty()).await.0, 200);
    for name in ["", "Main", "-main", &"m".repeat(41), "a b"] {
        let name = name.to_owned();
        let refusal = hub.change("anna", move |workspaces, everyone, _| workspaces.let_in(everyone, &name)).await.unwrap_err();
        assert_eq!(refusal.code(), "invalid_machine");
    }
}

#[tokio::test]
async fn what_a_provisioner_may_say_and_when() {
    let hub = Hub::new().await.with(&["carl"]).await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    let job = provisioner.job().await;
    let long = "x".repeat(501);
    for wrong in [
        json!({}),
        json!({ "step": "dance" }),
        json!({ "step": "accepted", "token": "0a1b" }),
        json!({ "step": "network", "token": "0123456789abcdef" }),
        json!({ "step": "accepted", "more": 1 }),
        json!({ "held": false }),
        json!({ "held": true, "until": "tomorrow" }),
        json!({ "done": false, "ok": true }),
        json!({ "done": true }),
        json!({ "done": true, "ok": true, "code": "full" }),
        json!({ "done": true, "ok": false }),
        json!({ "done": true, "ok": false, "code": "timeout" }),
        json!({ "done": true, "ok": true, "message": long }),
        json!({ "done": true, "ok": true, "image": "a b" }),
        json!([]),
    ] {
        assert_eq!(provisioner.reports(&job, wrong.clone()).await, refused(400, "invalid_body"), "{wrong}");
    }
    assert_eq!(provisioner.reports(&job, json!({ "step": "x".repeat(9000) })).await, refused(413, "payload_too_large"));
    assert_eq!(provisioner.reports(&json!({ "id": "pj_other" }), json!({ "step": "accepted" })).await, refused(404, "unknown_job"));
    let other = Provisioner::new(&hub, "other").await;
    assert_eq!(other.accepts(&job).await, refused(404, "unknown_job"), "it is another machine's");

    for early in [json!({ "step": "network" }), well()] {
        assert_eq!(provisioner.reports(&job, early).await, refused(409, "not_accepted"));
    }
    for token in [json!({ "step": "accepted" }), json!({ "step": "accepted", "token": "0123456789abcdef" })] {
        assert_eq!(provisioner.reports(&job, token).await, refused(409, "stale_token"));
    }
    assert_eq!(hub.is("anna").await, "queued");
    assert_eq!(provisioner.accepts(&job).await, ok());
    assert_eq!(provisioner.reports(&job, json!({ "step": "prepare" })).await, ok());
    assert_eq!(provisioner.accepts(&job).await, ok());
    assert_eq!(hub.is("anna").await, "making prepare", "accepted again, it changes nothing");
    assert_eq!(provisioner.reports(&job, json!({ "held": true, "until": null })).await, refused(409, "already_accepted"));

    // It may refuse a job without accepting it.
    hub.make("carl").await;
    let job = provisioner.job().await;
    let image = json!({ "done": true, "ok": false, "code": "image_missing", "message": "there is no \u{1b}[31mimage\u{202e}\n" });
    assert_eq!(provisioner.reports(&job, image).await, ok());
    assert_eq!(hub.mails().await, [not_made("carl", "image_missing", "there is no [31mimage")], "without what a terminal would act on");
}

#[tokio::test]
async fn a_job_that_is_not_accepted_waits_for_the_next_line() {
    let hub = Hub::new().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    let job = provisioner.job().await;
    hub.passes(119).await;
    hub.passes(1).await;
    hub.passes(600).await;
    assert!(provisioner.is_idle().await, "whoever let it wait is not given it again");
    provisioner.connects(&hub).await;
    let again = provisioner.job().await;
    assert_eq!((&again["id"], provisioner.accepts(&again).await), (&job["id"], ok()));
}

#[tokio::test]
async fn what_may_have_been_bad_luck_is_tried_once_more() {
    let hub = Hub::new().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    let first = provisioner.does(failed("docker_error")).await;
    assert_eq!((hub.is("anna").await, provisioner.is_idle().await), ("queued".to_owned(), true));
    hub.passes(59).await;
    assert!(provisioner.is_idle().await);
    hub.passes(1).await;
    let second = provisioner.job().await;
    assert_eq!((&second["id"], second["token"] == first["token"]), (&first["id"], false));
    provisioner.accepts(&second).await;
    let runner = hub.connects(second["token"].as_str().unwrap(), "").await.unwrap();
    assert!(hub.mails().await.is_empty());
    hub.passes(600).await;
    assert_eq!(hub.mails().await, [not_made("anna", "timeout", "the provisioner reported no end within 10 minutes after it accepted the job")]);
    assert!(runner.ends().await, "the token that it was made with ends");
    let setup = hub.setup("anna").await;
    let sentence = "Your workspace couldn't be set up. The person who runs Tilee has been told and will fix it.";
    assert_eq!((&setup["state"], &setup["message"], &setup["messageSaid"]["code"]), (&json!("failed"), &json!(sentence), &json!("workspace.failed")), "and no more than that");

    // An administrator has it tried again.
    let again = async |hub: &Hub| hub.change("anna", |workspaces, everyone, account| workspaces.make_again(everyone, account)).await.map_err(|refusal| refusal.code().to_owned());
    let id = again(&hub).await.unwrap();
    assert_eq!(again(&hub).await, Err("not_failed".to_owned()));
    let third = provisioner.does(well()).await;
    assert_eq!((&third["id"], again(&hub).await), (&json!(id), Err("not_failed".to_owned())));
    let _runner = hub.connects(third["token"].as_str().unwrap(), "").await.unwrap();
    assert_eq!((hub.is("anna").await, hub.mails().await), ("ready".to_owned(), vec![is_ready()]), "its person was told of the trouble");
}

#[tokio::test]
async fn other_failures_are_for_good_at_once() {
    for (code, is_final) in [("invalid_job", true), ("exists_unmanaged", true), ("full", true), ("hub_missing", true), ("prepare_failed", false), ("start_failed", false)] {
        let hub = Hub::new().await;
        let mut provisioner = Provisioner::at(&hub, "main").await;
        hub.make("anna").await;
        provisioner.does(failed(code)).await;
        assert_eq!(hub.is("anna").await, if is_final { "failed" } else { "queued" }, "{code}");
    }
}

#[tokio::test]
async fn a_runner_that_does_not_come() {
    let hub = Hub::new().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    provisioner.does(well()).await;
    hub.passes(179).await;
    assert_eq!(hub.is("anna").await, "starting");
    hub.passes(1).await;
    assert_eq!(hub.is("anna").await, "queued");
    hub.passes(60).await;
    let job = provisioner.does(well()).await;
    hub.passes(180).await;
    assert_eq!(hub.mails().await, [not_made("anna", "no_connect", "the workspace's runner did not connect within 3 minutes after it was made")]);
    assert_eq!(hub.connects(job["token"].as_str().unwrap(), "").await.err(), Some(401));

    // Then somebody makes it by hand.
    let token = secrets::hash("bw_by_hand");
    hub.sql(&format!("INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES ('anna', '{token}', '{TIME}', 0)")).await;
    let _runner = hub.connects("bw_by_hand", "").await.unwrap();
    assert_eq!((hub.is("anna").await, hub.mails().await.len()), ("ready".to_owned(), 0));
}

#[tokio::test]
async fn a_person_waits_two_minutes_before_they_are_written_to() {
    let hub = Hub::new().await;
    hub.make("anna").await;
    hub.passes(120).await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let job = provisioner.does(well()).await;
    let _runner = hub.connects(job["token"].as_str().unwrap(), "").await.unwrap();
    assert_eq!(hub.mails().await, [is_ready()]);
}

#[tokio::test]
async fn a_restart_changes_nothing() {
    let hub = Hub::new().await.with(&["carl", "dora", "emil"]).await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let mut jobs = Vec::new();
    for account in ["anna", "carl", "dora", "emil"] {
        hub.make(account).await;
        hub.kit.clock.move_by(1);
        jobs.push(provisioner.job().await);
    }
    provisioner.accepts(&jobs[1]).await;
    provisioner.accepts(&jobs[2]).await;
    provisioner.reports(&jobs[2], well()).await;
    provisioner.reports(&jobs[3], json!({ "held": true })).await;
    drop(provisioner.line.take());
    let hub = hub.again().await;
    assert_eq!([hub.is("anna").await, hub.is("carl").await, hub.is("dora").await, hub.is("emil").await], ["queued", "making accepted", "starting", "queued"]);
    provisioner.connects(&hub).await;
    let again = [provisioner.job().await, provisioner.job().await];
    assert_eq!((&again[0]["handle"], &again[1]["handle"], provisioner.is_idle().await), (&json!("anna"), &json!("emil"), true));
    assert_eq!(provisioner.reports(&jobs[1], well()).await, ok());
    hub.passes(180).await;
    assert_eq!([hub.is("carl").await, hub.is("dora").await], ["queued", "queued"], "their runners did not come");
}

#[tokio::test]
async fn a_new_workspace_goes_where_the_most_room_is() {
    let hub = Hub::new().await.with(&["carl", "dora", "emil"]).await;
    let (mut large, mut small) = (Provisioner::at(&hub, "large").await, Provisioner::at(&hub, "small").await);
    small.has(&[], 3, "64g").await;
    large.has(&[], 20, "6g").await;
    hub.make("anna").await;
    assert_eq!(large.job().await["handle"], "anna", "four fit into its memory");
    hub.make("carl").await;
    assert_eq!(large.job().await["handle"], "carl", "now three fit, and it is the first");
    hub.make("dora").await;
    assert_eq!(small.job().await["handle"], "dora", "those on their way count");
    // It counts Anna itself now.
    large.has(&["anna"], 20, "12g").await;
    hub.make("emil").await;
    assert_eq!(large.job().await["handle"], "emil");
}

#[tokio::test]
async fn a_machine_without_room_leaves_it_to_the_next() {
    let hub = Hub::new().await;
    let (mut one, mut two) = (Provisioner::at(&hub, "one").await, Provisioner::at(&hub, "two").await);
    hub.make("anna").await;
    let first = one.job().await;
    assert_eq!(one.reports(&first, failed("full")).await, ok());
    let second = two.job().await;
    assert_eq!((&second["id"], one.accepts(&first).await), (&first["id"], refused(404, "unknown_job")));
    assert_eq!(two.reports(&second, failed("memory_budget")).await, ok());
    assert_eq!((hub.is("anna").await, one.is_idle().await), ("failed".to_owned(), true));
    assert_eq!(hub.mails().await, [not_made("anna", "memory_budget", "what went wrong: memory_budget")]);
}

#[tokio::test]
async fn a_workspace_has_one_machine_and_waits_for_it() {
    let hub = Hub::new().await.with(&["carl"]).await;
    let start = async |hub: &Hub, handle: &str| {
        let job = format!("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_{handle}', '{handle}', 'start', 'queued', '{TIME}', '{TIME}')");
        hub.sql(&job).await;
        hub.passes(0).await;
    };
    let mut home = Provisioner::at(&hub, "home").await;
    hub.make("anna").await;
    home.does(well()).await;
    home.line = None;
    home.has(&["carl"], 8, "12g").await;
    let mut away = Provisioner::at(&hub, "away").await;
    home.connects(&hub).await;
    start(&hub, "anna").await;
    assert_eq!(home.job().await, json!({ "id": "pj_anna", "type": "start", "handle": "anna" }), "where it was made");
    start(&hub, "carl").await;
    assert_eq!(home.job().await["handle"], "carl", "or where it is, as the machine says");
    assert!(away.is_idle().await);
    assert_eq!(home.accepts(&json!({ "id": "pj_anna" })).await, ok(), "it brings no token");
    assert_eq!(home.reports(&json!({ "id": "pj_anna" }), json!({ "done": true, "ok": true })).await, ok());

    // It does not go elsewhere while its machine is away, until that is forgotten.
    home.line = None;
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    away.connects(&hub).await;
    assert!(away.is_idle().await);
    home.leaves(&hub).await;
    assert_eq!(away.job().await["handle"], "carl");
    let refusal = hub.change("anna", |workspaces, everyone, _| workspaces.forget_machine(everyone, "nowhere")).await.unwrap_err();
    assert_eq!(refusal.code(), "unknown_machine");
}

#[tokio::test]
async fn a_machine_says_what_it_has_in_one_form() {
    let hub = hub().await;
    let provisioner = Provisioner::new(&hub, "main").await;
    let good = json!({
        "machine": "main",
        "workspaces": [{ "handle": "anna", "running": true, "managed": true, "memory": 1024, "deleteAt": "2026-06-08T12:00:00.000Z" }],
        "capacity": { "maxWorkspaces": 8, "workspaces": 1, "memoryBudget": "12g", "memoryCommitted": "1536m" },
    });
    assert_eq!(provisioner.says("PUT", INVENTORY, good.to_string()).await, ok());
    let kept = hub
        .ask(|everyone| everyone.db().query_one("SELECT inventory, reported_at FROM provisioners", [], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).unwrap())
        .await;
    assert_eq!(kept, (good.to_string(), TIME.to_owned()));
    for (place, wrong) in [
        ("/machine", json!("other")),
        ("/workspaces/0/handle", json!("Anna")),
        ("/workspaces/0/running", json!("yes")),
        ("/workspaces/0/memory", json!("much")),
        ("/workspaces/0/deleteAt", json!("soon")),
        ("/workspaces/0", json!({ "handle": "anna" })),
        ("/workspaces", json!(vec![good["workspaces"][0].clone(); 1001])),
        ("/capacity/maxWorkspaces", json!(-1)),
        ("/capacity", json!({})),
    ] {
        let mut bad = good.clone();
        *bad.pointer_mut(place).unwrap() = wrong;
        assert_eq!(provisioner.says("PUT", INVENTORY, bad.to_string()).await, refused(400, "invalid_body"), "{place}");
    }
    assert_eq!(provisioner.says("PUT", INVENTORY, " ".repeat(256 * 1024 + 1)).await, refused(413, "payload_too_large"));
}

#[tokio::test]
async fn while_a_workspace_is_held_nothing_is_done_to_it() {
    let hub = Hub::new().await;
    let holds = hub.socket().with_file_name("holds");
    std::fs::create_dir(&holds).unwrap();
    std::fs::write(holds.join("anna.json"), r#"{"since":"","until":"2026-06-01T12:01:00.000Z","why":"export","owner":""}"#).unwrap();
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    provisioner.connects(&hub).await;
    hub.passes(59).await;
    assert!(provisioner.is_idle().await);
    hub.passes(1).await;
    assert_eq!(provisioner.job().await["handle"], "anna");
}

#[tokio::test]
async fn whoever_asked_for_a_workspace_gets_none_after_a_day() {
    let hub = Hub::new().await.with(&["carl", "dora"]).await;
    let ends = "2026-06-02T12:00:00.000Z";
    hub.sql(&format!("INSERT INTO managed_requests (user_id, requested_at, ends_at) SELECT id, '{TIME}', '{ends}' FROM users WHERE id <> 'ben'")).await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    // Anna's is ready, Carl's cannot be made, and Dora's is never begun.
    hub.make("anna").await;
    let job = provisioner.does(well()).await;
    let _runner = hub.connects(job["token"].as_str().unwrap(), "").await.unwrap();
    hub.make("carl").await;
    provisioner.does(failed("image_missing")).await;
    hub.make("dora").await;
    let doras = provisioner.job().await;
    provisioner.reports(&doras, json!({ "held": true })).await;
    let moved = async |hub: &Hub| hub.news().await.into_iter().filter(|line| line.contains("moved")).collect::<Vec<_>>();
    assert_eq!(moved(&hub).await, ["carl moved to the hub, Taken"]);
    hub.passes(24 * 3600 - 1).await;
    assert_eq!((moved(&hub).await.len(), hub.is("dora").await), (0, "queued".to_owned()));
    hub.passes(1).await;
    assert_eq!(moved(&hub).await, ["dora moved to the hub, Taken"]);
    assert_eq!(provisioner.accepts(&doras).await, refused(409, "job_ended"));
    let left = hub
        .ask(|everyone| {
            everyone
                .db()
                .query_one("SELECT (SELECT count(*) FROM managed_requests), (SELECT group_concat(user_id ORDER BY user_id) FROM workspace_tokens)", [], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .unwrap()
        })
        .await;
    assert_eq!(left, (0, "anna,ben".to_owned()));
}

#[tokio::test]
async fn no_workspace_is_made_for_an_account_that_has_its_board_elsewhere() {
    let hub = Hub::new().await;
    hub.make("anna").await;
    hub.sql("UPDATE users SET workspace_mode = 'hub' WHERE id = 'anna'").await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    assert!(provisioner.is_idle().await);
    let why = "the account is not managed (its board is on the hub, or it has a workspace of its own)";
    assert_eq!(hub.mails().await, [not_made("anna", "not_needed", why)]);
}

#[tokio::test]
async fn a_machines_scripts_ask_about_the_workspaces_made_there() {
    let hub = Hub::new().await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    hub.make("anna").await;
    provisioner.does(well()).await;
    provisioner.has(&["anna", "ben"], 8, "12g").await;
    let runs = async |args: &[&str]| provisioner.says("POST", COMMAND, json!({ "args": args }).to_string()).await;
    let printed = |code: u8, out: &[&str], err: &[&str]| (200, json!({ "code": code, "out": out, "err": err }).to_string());
    assert_eq!(runs(&["wake", "anna", "--now"]).await, printed(0, &["wake anna --now"], &[]));
    assert_eq!(runs(&["workspaces"]).await, printed(0, &["anna awake"], &[]));
    assert_eq!(runs(&["busy", "ben"]).await, printed(1, &[], &["the hub had no workspace of \"ben\" made on this machine"]), "whatever the machine says it has");
    assert_eq!(runs(&["delete", "anna"]).await, printed(2, &[], &["\"delete\" cannot be asked from another machine; run it on the hub's own"]));
    assert_eq!(runs(&["wake"]).await.0, 200);
    for wrong in [json!({}), json!({ "args": [] }), json!({ "args": vec!["x"; 13] }), json!({ "args": ["x".repeat(201)] })] {
        assert_eq!(provisioner.says("POST", COMMAND, wrong.to_string()).await, refused(400, "invalid_body"));
    }
}

#[tokio::test]
async fn the_socket_is_for_its_folders_group_and_goes_with_the_hub() {
    let hub = hub().await;
    let socket = hub.socket();
    assert_eq!(std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777, 0o660);
    let second = hub.workspaces.listen(async |_| unreachable!()).await.unwrap_err();
    assert_eq!(second.to_string(), format!("PROVISIONER_SOCKET: the hub cannot listen on {}: another process listens on it (a second hub?)", socket.display()));
    hub.kit.work.end();
    while socket.exists() {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }

    // One that nobody listens on any more is taken away, and nothing else is.
    drop(UnixListener::bind(&socket).unwrap());
    let listens = async |path: &str| {
        let data = tempfile::tempdir().unwrap();
        let env: Env =
            [("MODE", "server"), ("DATA_DIR", data.path().to_str().unwrap()), ("PUBLIC_ORIGIN", "https://tilee.example"), ("PROVISIONER_SOCKET", path)].into_iter().collect();
        let kit = Kit::open(&env, Tuning::default(), Clock::new(), Log::new(Box::new(|_| ()))).unwrap();
        let workspaces = without_mail(&kit, &env)?;
        workspaces.listen(async |_| unreachable!()).await.map_err(|wrong| wrong.to_string())
    };
    assert_eq!(listens(socket.to_str().unwrap()).await, Ok(()));
    let file = socket.with_file_name("file");
    std::fs::write(&file, "kept").unwrap();
    let why = listens(file.to_str().unwrap()).await.unwrap_err();
    assert!(why.ends_with("a file of that name exists and is not a socket; it is left alone") && std::fs::read(&file).unwrap() == b"kept", "{why}");
    let why = listens(file.join("hub.sock").to_str().unwrap()).await.unwrap_err();
    assert!(why.ends_with("is not a folder"), "{why}");
    let why = listens(socket.with_file_name("no").join("hub.sock").to_str().unwrap()).await.unwrap_err();
    assert!(why.ends_with("does not exist (on a server, the volume board-provision)"), "{why}");
    for path in ["hub.sock", "/run/", "/run/../hub.sock", "/run//hub.sock"] {
        assert_eq!(listens(path).await.unwrap_err(), format!("PROVISIONER_SOCKET must be the absolute path of the socket, such as /run/board-provision/hub.sock; got \"{path}\""));
    }
    assert!(listens(&format!("/{}", "x".repeat(100))).await.unwrap_err().ends_with("got 101"));
    assert_eq!(listens("").await, Ok(()), "without one, no machine is let in");
}
