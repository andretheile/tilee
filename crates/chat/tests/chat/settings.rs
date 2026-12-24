//! What a person chooses for the runs of their agents, on the page of the settings and by a command in the chat.

use serde_json::{Value, json};

use crate::hub::{Hub, NOW, TileChat, routine, said};

const MODELS: &str = "/api/agents/models";

async fn stands(hub: &Hub) -> Value {
    hub.asks("GET", MODELS, Value::Null).await.1
}

async fn chooses(hub: &Hub, choice: Value) -> Value {
    let (status, body) = hub.asks("PUT", MODELS, choice).await;
    assert_eq!(status, 200, "{body}");
    body
}

/// Writes a command; the text of what the hub answers.
async fn commands(hub: &Hub, conversation: &str, text: &str) -> String {
    let (status, answer) = hub.asks("POST", "/api/chat/messages", json!({ "text": text, "conversation": conversation })).await;
    assert_eq!((status, &answer["run"], &answer["message"]["text"]), (200, &Value::Null, &json!(text)), "{answer}");
    answer["notice"]["text"].as_str().unwrap().to_owned()
}

fn agent(levels: Value, models: Value) -> Value {
    json!({ "installed": true, "signedIn": true, "internetLevels": levels, "separationRev": 1, "models": models })
}

#[tokio::test]
async fn nothing_chosen_is_the_default_of_each_kind_of_run() {
    let hub = Hub::new().await;
    let stands = stands(&hub).await;
    let of = |builder: Value, assistant: Value, routine: Value| {
        let [builder, assistant, routine] = [builder, assistant, routine].map(|model| json!({ "model": model, "effort": null }));
        json!({ "builder": builder, "assistant": assistant, "routine": routine })
    };
    let none = of(Value::Null, Value::Null, Value::Null);
    assert_eq!((&stands["settings"]["claude"], &stands["defaults"]["codex"]), (&none, &none));
    assert_eq!(stands["defaults"]["claude"], of(json!("opus"), json!("opus"), json!("haiku")));
    assert_eq!(stands["internet"], json!({ "assistant": "search", "routine": "off", "sites": [] }));
    assert_eq!(stands["internetDefaults"], json!({ "assistant": "search", "routine": "off" }));
    assert_eq!(stands["choices"]["claude"], json!({ "models": ["opus", "sonnet", "haiku", "fable"], "efforts": ["low", "medium", "high", "xhigh", "max"] }));
    assert_eq!(stands["choices"].as_object().unwrap().len(), 6);
}

#[tokio::test]
async fn a_choice_changes_only_what_it_names() {
    let hub = Hub::new().await;
    let mut page = hub.page();
    let answer =
        chooses(&hub, json!({ "agent": "claude", "builder": { "model": "sonnet[1m]", "effort": "high" }, "internet": { "sites": ["b.example", "*.a.example", "b.example"] } }))
            .await;
    assert_eq!(answer["settings"]["claude"]["builder"], json!({ "model": "sonnet[1m]", "effort": "high" }));
    assert_eq!(answer["internet"], json!({ "assistant": "search", "routine": "off", "sites": ["b.example", "*.a.example"] }));
    assert_eq!(hub.told(&mut page).await, ["models"]);
    chooses(&hub, json!({ "agent": "claude", "routine": { "effort": "low" } })).await;
    chooses(&hub, json!({ "internet": { "assistant": "sites" } })).await;
    // What was found out about the assistant's web counts for its level.
    assert_eq!(hub.told(&mut page).await, ["models", "agents", "models"]);
    let mut runner = hub.runner().await;
    hub.writes("builder", "Add a clock").await;
    hub.writes("assistant", "What is on today?").await;
    let [built, asked] = [runner.hears().await, runner.hears().await];
    assert_eq!((&built["model"], &built["effort"], built.get("internet")), (&json!("sonnet[1m]"), &json!("high"), None));
    assert_eq!((&asked["model"], &asked["internet"], &asked["sites"]), (&json!("opus"), &json!("sites"), &json!(["b.example", "*.a.example"])));
    hub.ends(asked["run"].as_str().unwrap(), "Nothing.").await;
    hub.change(|chat, own| chat.start(own, routine())).await.unwrap();
    hub.kit.work.settled().await;
    let done = runner.hears().await;
    assert_eq!((&done["model"], &done["effort"], &done["internet"]), (&json!("haiku"), &json!("low"), &json!("off")));

    // Null goes back to the default.
    let answer = chooses(&hub, json!({ "agent": "claude", "builder": null, "internet": { "sites": [] } })).await;
    assert_eq!(answer["settings"]["claude"]["builder"], json!({ "model": null, "effort": null }));
    assert_eq!(answer["settings"]["claude"]["routine"]["effort"], "low");
    assert_eq!(answer["internet"], json!({ "assistant": "sites", "routine": "off", "sites": [] }));
}

#[tokio::test]
async fn a_choice_that_is_none_changes_nothing() {
    let hub = Hub::new().await;
    let before = stands(&hub).await;
    let many: Vec<String> = (0..51).map(|n| format!("s{n}.example")).collect();
    for (code, wrong) in [
        ("invalid_agent", json!({})),
        ("invalid_agent", json!({ "agent": "cursor", "builder": null })),
        ("invalid_agent", json!({ "builder": null, "internet": { "assistant": "off" } })),
        ("invalid_body", json!({ "agent": "claude", "planner": null })),
        ("invalid_model", json!({ "agent": "claude", "builder": "opus" })),
        ("invalid_model", json!({ "agent": "claude", "builder": { "model": "opus 4" } })),
        ("invalid_model", json!({ "agent": "claude", "builder": { "model": 4 } })),
        ("invalid_effort", json!({ "agent": "claude", "builder": { "model": "opus", "effort": "ultra" } })),
        ("invalid_internet", json!({ "internet": null })),
        ("invalid_internet", json!({ "internet": ["off"] })),
        ("invalid_internet", json!({ "internet": { "assistant": "OFF" } })),
        ("invalid_internet", json!({ "internet": { "routine": null } })),
        ("invalid_internet", json!({ "internet": { "builder": "off" } })),
        ("invalid_site", json!({ "internet": { "assistant": "open", "sites": ["a.example", "https://b.example"] } })),
        ("invalid_site", json!({ "internet": { "sites": "a.example" } })),
        ("invalid_site", json!({ "internet": { "sites": many } })),
    ] {
        assert_eq!(hub.refused("PUT", MODELS, wrong.clone()).await, (400, code.to_owned()), "{wrong}");
    }
    assert_eq!(hub.gets("bw_anna", MODELS).await.0, 403);
    assert_eq!(stands(&hub).await, before);
}

#[tokio::test]
async fn a_command_is_answered_without_an_agent() {
    // The workspace is away.
    let hub = Hub::new().await;
    let sent = json!({ "text": "/help", "conversation": "assistant", "key": "the-same-key" });
    let first = hub.asks("POST", "/api/chat/messages", sent.clone()).await;
    assert_eq!((first.0, &first.1["notice"]["notice"], &first.1["notice"]["at"]), (200, &json!("command"), &json!(NOW)));
    // It is taken once.
    assert_eq!(hub.asks("POST", "/api/chat/messages", sent).await, first);
    assert_eq!(hub.reads("assistant").await["messages"].as_array().unwrap().len(), 2);

    let mut page = hub.page();
    commands(&hub, "builder", "/stop").await;
    let heard: Vec<_> = page.heard().await.iter().map(|event| event["message"]["text"].clone()).collect();
    assert_eq!(heard, ["/stop", "Nothing is running in this conversation."]);
    assert_eq!(commands(&hub, "builder", "/NEW").await, "New conversation");
    assert_eq!(hub.refused("POST", "/api/chat/messages", json!({ "text": "/help", "conversation": "assistant:todo" })).await, (404, "unknown_tile_chat".into()));
}

#[tokio::test]
async fn a_command_stops_the_run_of_its_conversation() {
    let hub = Hub::new().await;
    let mut runner = hub.runner().await;
    let run = hub.run("assistant", "Count to a million").await;
    runner.hears().await;
    hub.has("anna", TileChat(json!({ "widget": "todo" }))).await;
    assert_eq!(commands(&hub, "assistant:todo", "/stop").await, "Nothing is running in this conversation.");
    assert_eq!(commands(&hub, "assistant", "/stop").await, "Stopping the run that is going.");
    let stops = runner.hears().await;
    assert_eq!((&stops["type"], &stops["run"]), (&json!("run-cancel"), &json!(run)));
}

#[tokio::test]
async fn a_command_shows_and_sets_what_the_settings_do() {
    let hub = Hub::new().await;
    hub.reports(json!({ "claude": agent(json!(["off", "search", "open"]), json!(["opus", "next"])) })).await;
    hub.has("anna", TileChat(json!({ "widget": "todo" }))).await;
    for (text, says) in [
        ("/model", "The assistant uses “opus” (the default). Choices: opus, next, sonnet, haiku, fable; your account may offer other names too."),
        ("/model my model", "“my model” is not a model name. Choices: opus, next, sonnet, haiku, fable; your account may offer other names too."),
        ("/model sonnet", "The assistant now uses “sonnet”. A larger model uses more of your allowance."),
        ("/effort", "The assistant thinks at Claude Code's own level (the default). Levels: low, medium, high, xhigh, max."),
        ("/effort HIGH", "The assistant now thinks at “high”. A higher level uses more of your allowance."),
        ("/effort", "The assistant thinks at “high”. Levels: low, medium, high, xhigh, max."),
        ("/effort none", "“none” is not a thinking level of Claude Code. Levels: low, medium, high, xhigh, max."),
        ("/model", "The assistant uses “sonnet”. Choices: opus, next, sonnet, haiku, fable; your account may offer other names too."),
        ("/web SEARCH now", "“SEARCH now” is not a level. Levels: off, search, sites, open."),
    ] {
        assert_eq!(commands(&hub, "assistant:todo", text).await, says, "{text}");
    }
    let mut page = hub.page();
    let sites = commands(&hub, "assistant", "/web Sites").await;
    assert!(sites.starts_with("The assistant now has “sites”. Web search, and pages on the sites you list"), "{sites}");
    let falls_short = "Your list of sites is empty: add sites in Settings, Models and internet. Claude Code cannot limit pages to your sites; it will search only.";
    assert!(sites.ends_with(falls_short), "{sites}");
    let told = hub.told(&mut page).await;
    assert_eq!(told.iter().filter(|name| *name != "chat").collect::<Vec<_>>(), ["agents", "models"]);
    assert!(commands(&hub, "assistant", "/web").await.ends_with("it will search only. Levels: off, search, sites, open."));
    assert!(commands(&hub, "builder", "/web off").await.starts_with("The builder always has the internet"));

    let stands = stands(&hub).await;
    assert_eq!(stands["settings"]["claude"]["assistant"], json!({ "model": "sonnet", "effort": "high" }));
    assert_eq!((&stands["settings"]["claude"]["builder"]["model"], &stands["internet"]["assistant"]), (&Value::Null, &json!("sites")));

    assert_eq!(commands(&hub, "assistant", "/model Reset").await, "The assistant uses the default again: “opus”.");
    assert_eq!(commands(&hub, "assistant", "/effort default").await, "The assistant thinks at Claude Code's own level again.");
    assert!(commands(&hub, "assistant", "/web default").await.starts_with("The assistant now has “search”."));
    // The person's words are kept as they are, and so is the answer.
    let state = hub.reads("builder").await;
    assert_eq!(said(&state)[0], ("user", "/web off"));
}

#[tokio::test]
async fn without_an_agent_there_is_no_model_to_choose() {
    let hub = Hub::new().await;
    hub.has("anna", crate::hub::Chosen(json!({ "agent": "cursor", "by": "user" }))).await;
    for text in ["/model opus", "/effort"] {
        assert!(commands(&hub, "assistant", text).await.starts_with("Connect an agent and choose it for the chat first"), "{text}");
    }
    assert!(commands(&hub, "assistant", "/web").await.starts_with("The assistant has “search” (the default)."));
}
