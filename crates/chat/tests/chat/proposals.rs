//! What an agent asks its person to do in the settings, and what they answer.

use serde_json::{Value, json};

use crate::hub::{Hub, PHONE, Page, routine};

/// A run of Anna's that goes, and the token with which its agent acts.
struct Run {
    id: String,
    token: String,
}

impl Hub {
    async fn begins(&self, runner: &mut Page, conversation: &str) -> Run {
        let id = self.run(conversation, "Please").await;
        let token = runner.hears().await["runToken"].as_str().unwrap().to_owned();
        Run { id, token }
    }

    async fn wants(&self, run: &Run, what: Value) -> (u16, Value) {
        self.posts(&run.token, &format!("/api/workspace/runs/{}/settings", run.id), what).await
    }

    /// The code of the refusal of what a run asks for.
    async fn wants_in_vain(&self, run: &Run, what: Value) -> (u16, String) {
        let (status, body) = self.wants(run, what.clone()).await;
        (status, body["error"]["code"].as_str().unwrap_or_else(|| panic!("{what} was not refused: {body}")).to_owned())
    }

    /// What was proposed, the newest first.
    async fn proposed(&self) -> Vec<Value> {
        self.asks("GET", "/api/chat/settings", Value::Null).await.1["proposals"].as_array().unwrap().clone()
    }

    /// The settings of which Anna's bell says that they wait for her.
    async fn rings(&self) -> Vec<Value> {
        let (_, notices) = self.asks("GET", "/api/notices", Value::Null).await;
        notices["notices"].as_array().unwrap().iter().filter(|notice| notice["kind"] == "settings-proposal").map(|notice| notice["settings"].clone()).collect()
    }

    async fn sets(&self, sql: &'static str) {
        self.kit.change_all(move |everyone| Ok(everyone.db().execute_batch(sql)?)).await.unwrap();
    }

    async fn last(&self, conversation: &str) -> Value {
        self.reads(conversation).await["messages"].as_array().unwrap().last().unwrap().clone()
    }
}

#[tokio::test]
async fn a_proposal_changes_nothing_until_the_person_did() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    let (status, answer) = hub.wants(&run, json!({ "set": { "language": "de", "timezone": "Europe/Berlin" } })).await;
    assert_eq!((status, &answer["shown"], answer.get("channel")), (201, &json!(true), None), "{answer}");
    // What it says later goes with what it said before, and what it names again is as it says last.
    assert_eq!(hub.wants(&run, json!({ "set": { "timezone": "Europe/Vienna", "thinking.assistant": "high" } })).await.0, 201);
    let changes = json!([
        { "name": "language", "value": "de", "now": "en" },
        { "name": "timezone", "value": "Europe/Vienna", "now": "UTC" },
        { "name": "thinking.assistant", "value": "high", "now": "default", "agent": "claude" },
    ]);
    let proposed = hub.proposed().await;
    assert_eq!((proposed.len(), &proposed[0]["changes"], &proposed[0]["became"], &proposed[0]["run"]), (1, &changes, &Value::Null, &json!(run.id)));
    assert_eq!(hub.asks("GET", "/api/agents/models", Value::Null).await.1["settings"]["claude"]["assistant"]["effort"], Value::Null);
    assert_eq!(hub.rings().await, [json!(["language", "timezone", "thinking.assistant"])]);

    hub.ends(&run.id, "").await;
    let answer = hub.last("assistant").await;
    assert_eq!((&answer["settings"], &answer["textSaid"]["code"]), (&json!(true), &json!("chat.settings_only")));

    // Nobody can say that it is done before it is.
    let path = format!("/api/chat/settings/{}", run.id);
    assert_eq!(hub.refused("POST", &path, json!({ "set": true })).await, (409, "not_set".into()));
    hub.sets("UPDATE users SET language = 'de', timezone = 'Europe/Vienna' WHERE id = 'anna'").await;
    hub.asks("PUT", "/api/agents/models", json!({ "agent": "claude", "assistant": { "effort": "high" } })).await;
    let mut page = hub.page_of("asked-settings");
    let (status, done) = hub.asks("POST", &path, json!({ "set": true })).await;
    assert_eq!((status, &done["became"]), (200, &json!("set")));
    assert_eq!(hub.told(&mut page).await, ["asked-settings", "notices"]);
    assert_eq!(hub.rings().await, [] as [Value; 0]);
    assert_eq!(hub.refused("POST", &path, json!({ "set": false })).await, (409, "already_answered".into()));
    // It stays done, whatever the person changes after it.
    hub.sets("UPDATE users SET language = 'en' WHERE id = 'anna'").await;
    assert_eq!((&hub.proposed().await[0]["became"], hub.rings().await.len()), (&json!("set"), 0));
    // Once it is otherwise again, they can take their yes back.
    let (status, back) = hub.asks("POST", &path, json!({ "set": false })).await;
    assert_eq!((status, &back["became"], hub.rings().await.len()), (200, &json!("no"), 0));
    assert_eq!(hub.refused("POST", &path, json!({ "set": false })).await, (409, "already_answered".into()));
}

#[tokio::test]
async fn only_the_newest_proposal_of_a_setting_waits() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let mut runs = Vec::new();
    for (conversation, settings) in [
        ("assistant", json!({ "language": "de" })),
        ("builder", json!({ "timezone": "Europe/Berlin", "model.builder": "haiku" })),
        ("assistant", json!({ "language": "de", "model.builder": "sonnet" })),
    ] {
        let run = hub.begins(&mut runner, conversation).await;
        assert_eq!(hub.wants(&run, json!({ "set": settings })).await.0, 201);
        hub.ends(&run.id, "See below.").await;
        runs.push(run.id);
    }
    let became = |all: Vec<Value>| runs.iter().map(|run| all.iter().find(|one| one["run"] == **run).unwrap()["became"].clone()).collect::<Vec<_>>();
    assert_eq!(became(hub.proposed().await), [json!("replaced"), Value::Null, Value::Null]);
    // What the newer one says nothing about still waits in the older.
    assert_eq!(hub.rings().await.into_iter().filter(|names| *names == json!(["timezone"])).count(), 1);
    let (status, answer) = hub.asks("POST", &format!("/api/chat/settings/{}", runs[1]), json!({ "set": false })).await;
    assert_eq!((status, &answer["became"]), (200, &json!("no")));
    assert_eq!(hub.rings().await, [json!(["language", "model.builder"])]);
    // One that the person did in the settings themselves is done.
    hub.sets("UPDATE users SET language = 'de' WHERE id = 'anna'").await;
    assert_eq!(hub.rings().await.len(), 1);
    hub.asks("PUT", "/api/agents/models", json!({ "agent": "claude", "builder": { "model": "sonnet" } })).await;
    assert_eq!((became(hub.proposed().await), hub.rings().await.len()), (vec![json!("replaced"), json!("no"), json!("set")], 0));
    assert_eq!(hub.refused("POST", "/api/chat/settings/run_none", json!({ "set": false })).await, (404, "unknown_proposal".into()));
}

#[tokio::test]
async fn what_decides_who_may_what_cannot_be_proposed() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    for name in ["internet", "internet.assistant", "sharing", "apps", "password", "account", "e-mail-address", "agent", "Language", ""] {
        assert_eq!(hub.wants_in_vain(&run, json!({ "set": { name: "on" } })).await, (400, "unknown_setting".into()), "{name}");
    }
    for (name, value) in [
        ("language", json!("fr")),
        ("language", json!(1)),
        ("timezone", json!("Mars/Base")),
        ("model.assistant", json!("--dangerous")),
        ("model.assistant", json!("a/b")),
        ("thinking.builder", json!("huge")),
    ] {
        assert_eq!(hub.wants_in_vain(&run, json!({ "set": { name: value } })).await, (400, "invalid_value".into()), "{name} {value}");
    }
    assert_eq!(hub.wants_in_vain(&run, json!({ "set": { "language": "en" } })).await, (409, "same_value".into()));
    // One that cannot be switched here, as there is nothing yet to switch.
    for name in ["sleep", "telegram.assistant", "mail.on", "mail.assistant", "device.waits"] {
        assert_eq!(hub.wants_in_vain(&run, json!({ "set": { name: "off" } })).await, (409, "not_possible".into()), "{name}");
    }
    assert_eq!(hub.wants_in_vain(&run, json!({ "set": {} })).await, (400, "invalid_body".into()));
    // What is refused is refused as a whole.
    assert_eq!(hub.wants_in_vain(&run, json!({ "set": { "language": "de", "sleep": "off" } })).await.0, 409);
    assert_eq!(hub.proposed().await, [] as [Value; 0]);
    // An account may have a model that no list has.
    let (_, answer) = hub.wants(&run, json!({ "set": { "model.assistant": "opus-next", "model.builder": "haiku" } })).await;
    assert_eq!(answer["unlisted"], json!(["opus-next"]));
}

#[tokio::test]
async fn only_an_agent_that_answers_its_person_asks_and_only_the_person_answers() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    let builds = hub.begins(&mut runner, "builder").await;
    let code = |(_, body): (u16, Value)| body["error"]["code"].as_str().unwrap_or("taken").to_owned();
    let path = |run: &Run| format!("/api/workspace/runs/{}/settings", run.id);
    let what = json!({ "set": { "language": "de" } });
    assert_eq!(code(hub.posts(&run.token, &path(&builds), what.clone()).await), "unknown_run");
    assert_eq!(code(hub.posts("bw_anna", &path(&run), what.clone()).await), "run_token_required");
    assert_eq!(code(hub.wants(&run, what.clone()).await), "taken");
    // An agent answers nothing, and sees no list of what was proposed.
    for token in [&run.token[..], &builds.token, "bw_anna"] {
        assert_ne!(hub.posts(token, &format!("/api/chat/settings/{}", run.id), json!({ "set": true })).await.0, 200);
        assert_ne!(hub.gets(token, "/api/chat/settings").await.0, 200);
    }
    hub.ends(&run.id, "See below.").await;
    assert_eq!(hub.posts(&run.token, &path(&run), what.clone()).await.0, 401);

    // Nobody is there to ask while a routine runs.
    hub.starts(routine()).await.unwrap();
    hub.kit.work.settled().await;
    let does = runner.hears().await;
    let does = Run { id: does["run"].as_str().unwrap().into(), token: does["runToken"].as_str().unwrap().into() };
    assert_eq!(code(hub.wants(&does, what).await), "token_not_allowed");
    assert_eq!(code(hub.gets(&does.token, "/api/workspace/settings").await), "token_not_allowed");
}

#[tokio::test]
async fn an_agent_reads_what_it_can_propose_and_which_pages_there_are() {
    let (hub, _telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    let (status, read) = hub.gets(&run.token, "/api/workspace/settings").await;
    assert_eq!((status, &read["agent"]), (200, &json!("claude")));
    let of = |name: &str| read["settings"].as_array().unwrap().iter().find(|one| one["name"] == name).unwrap().clone();
    assert_eq!(of("language"), json!({ "name": "language", "now": "en", "choices": ["en", "de"] }));
    assert_eq!(of("timezone"), json!({ "name": "timezone", "now": "UTC" }));
    let models = json!(["opus", "sonnet", "haiku", "fable"]);
    assert_eq!(of("model.routine"), json!({ "name": "model.routine", "now": "default", "default": "haiku", "choices": models }));
    assert_eq!(of("telegram.assistant"), json!({ "name": "telegram.assistant", "now": "on", "choices": ["on", "off"] }));
    assert_eq!((&of("mail.on")["now"], &of("mail.on")["not"]), (&Value::Null, &json!("this server has no such way to its people")));
    assert!(read["pages"].as_array().unwrap().iter().any(|page| page["page"] == "messages"));
    // A switch of a way that the person has.
    assert_eq!(hub.wants(&run, json!({ "set": { "telegram.assistant": "off" } })).await.0, 201);
    assert_eq!(hub.asks("PATCH", "/api/channels/telegram", json!({ "assistant": false })).await.0, 200);
    assert_eq!(hub.proposed().await[0]["became"], "set");
    assert_eq!(PHONE, 4001);
}

#[tokio::test]
async fn a_page_of_the_settings_stands_under_an_answer_by_its_name() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    for page in ["", "accounts", "sign-out", "../board", "https://evil.example", "Messages"] {
        assert_eq!(hub.wants_in_vain(&run, json!({ "open": page })).await, (400, "unknown_page".into()), "{page}");
    }
    for page in ["messages", "messages", "models-and-internet", "apps-with-access"] {
        assert_eq!(hub.wants(&run, json!({ "open": page })).await.0, 201, "{page}");
    }
    assert_eq!(hub.wants_in_vain(&run, json!({ "open": "look" })).await, (409, "too_many".into()));
    hub.ends(&run.id, "").await;
    let answer = hub.last("assistant").await;
    assert_eq!((&answer["pages"], &answer["textSaid"]["code"]), (&json!(["messages", "models-and-internet", "apps-with-access"]), &json!("chat.page_only")));
}

#[tokio::test]
async fn a_key_is_asked_for_by_a_name_that_a_tile_has() {
    let hub = Hub::new().await;
    let tile = json!({ "version": 1, "title": "Weather", "refresh": { "command": "node refresh.mjs", "every": "1h", "secrets": ["WEATHER_KEY"] } });
    let files = json!({
        "board.json": json!({ "version": 1, "title": "Annas", "pinned": [] }).to_string(),
        "widgets/weather/widget.json": tile.to_string(),
        "widgets/weather/index.html": "<!doctype html><p>",
    });
    hub.puts("/api/workspace/snapshot/draft", json!({ "commit": "abc1234", "files": files })).await;
    let mut runner = hub.runner().await;
    let run = hub.begins(&mut runner, "assistant").await;
    let (status, answer) = hub.wants(&run, json!({ "key": "WEATHER_KEY" })).await;
    assert_eq!((status, &answer), (201, &json!({ "shown": true, "tiles": ["weather"] })));
    // Nobody has the assistant collect a password for nothing, or one that is no key of a tile.
    assert_eq!(hub.wants_in_vain(&run, json!({ "key": "BANK_PASSWORD" })).await, (404, "unknown_key".into()));
    for name in ["PATH", "ANTHROPIC_API_KEY", "weather_key", "WEATHER KEY", ""] {
        assert_eq!(hub.wants_in_vain(&run, json!({ "key": name })).await, (400, "invalid_name".into()), "{name}");
    }
    // There is no way to hand over a value with it.
    for body in [json!({ "key": { "name": "WEATHER_KEY", "value": "s3cret" } }), json!({ "key": "WEATHER_KEY", "value": "s3cret" })] {
        assert_eq!(hub.wants(&run, body).await.0, 400);
    }
    hub.ends(&run.id, "").await;
    let answer = hub.last("assistant").await;
    assert_eq!((&answer["keys"], &answer["textSaid"]["code"]), (&json!(["WEATHER_KEY"]), &json!("chat.key_only")));

    // The builder may be about to make the tile that needs it.
    let builds = hub.begins(&mut runner, "builder").await;
    assert_eq!(hub.wants(&builds, json!({ "key": "TRAIN_KEY" })).await, (201, json!({ "shown": true, "tiles": [] })));
}

#[tokio::test]
async fn who_writes_from_elsewhere_hears_that_it_waits_on_the_board() {
    let (hub, telegram) = Hub::with_bot().await;
    let mut runner = hub.runner().await;
    telegram.write(PHONE, "Please speak German");
    let trigger = runner.hears().await;
    let run = Run { id: trigger["run"].as_str().unwrap().into(), token: trigger["runToken"].as_str().unwrap().into() };
    for what in [json!({ "set": { "language": "de" } }), json!({ "open": "messages" })] {
        assert_eq!(hub.wants(&run, what).await.1["channel"], "telegram");
    }
}
