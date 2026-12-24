//! What an account's archive has of the chat and of the agents.

use serde_json::{Map, Value, json};
use tilee_kit::Time;
use tilee_kit::archive::{About, How, With};

use crate::hub::{Hub, Internet, NOW, Settings, TileChat, Wish, access, routine, said, tile_chat};

const LATER: &str = "2026-12-24T20:00:00.000Z";
const NOTHING: With = With { tokens: false, logins: false };
const LOGINS: With = With { tokens: false, logins: true };

impl Hub {
    async fn archive(&self, account: &str, with: With) -> Map<String, Value> {
        tilee_chat::archive().take(&self.kit, account, with).await.unwrap().write().unwrap()
    }

    /// Puts an archive into the account `club`, and answers what is said to be left out.
    async fn clubs(&self, file: Map<String, Value>, is_restore: bool, with: With) -> Vec<String> {
        let read = tilee_chat::archive().read(file).unwrap();
        let (judged, how) = (read.clone(), How::new(&self.kit, "club".into(), is_restore, with, None));
        let (says, how) = self.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await.unwrap();
        read.put(&self.kit, how).await.unwrap();
        says.left_out.into_iter().map(|item| item.text).collect()
    }
}

fn about(file: &Map<String, Value>, now: &str) -> About {
    tilee_chat::archive().read(file.clone()).unwrap().about(LOGINS, now.parse::<Time>().unwrap())
}

fn wrong(file: &Map<String, Value>, at: &str, value: Value) -> String {
    let mut file = Value::Object(file.clone());
    *file.pointer_mut(at).unwrap_or_else(|| panic!("{at} is not there")) = value;
    tilee_chat::archive().read(serde_json::from_value(file).unwrap()).map(drop).expect_err(at)
}

/// Anna wrote to her assistant in two chats, and decided this and that.
async fn world() -> Hub {
    let hub = Hub::new().await;
    let _runner = hub.runner().await;
    hub.has("anna", tile_chat("todo")).await;
    let run = hub.run("assistant:todo", "What is due?").await;
    hub.ends(&run, "Ship the archive").await;
    hub.starts(routine()).await.unwrap();
    hub.kit.work.settled().await;
    let run = hub.reads("assistant").await["run"]["id"].as_str().unwrap().to_owned();
    hub.ends(&run, "Only the fern").await;
    // This chat was removed on another hub, which left something behind.
    hub.has("anna", tile_chat("gone")).await;
    let run = hub.run("assistant:gone", "Of a removed chat").await;
    hub.ends(&run, "Gone").await;
    hub.change(|_, own| Ok(own.delete::<TileChat>("gone")?)).await;

    hub.has("anna", Wish(json!({ "set": null, "text": "Short answers.", "at": NOW }))).await;
    hub.has("anna", Wish(json!({ "set": "todo", "text": "No jokes.\n\nNone.", "at": NOW }))).await;
    hub.has("anna", Internet(json!({ "assistant": "open", "routine": "off", "sites": ["tilee.example"] }))).await;
    hub.has("anna", Settings(json!({ "agent": "claude", "settings": { "assistant": { "model": "sonnet", "effort": "low" } } }))).await;
    hub.has("anna", access(json!(LATER), true, Value::Null)).await;
    hub
}

/// Without the times, which are as they were.
fn lines(file: &Map<String, Value>) -> Vec<(&str, &str)> {
    file["chat"]["messages"].as_array().unwrap().iter().map(|line| (line["conversation"].as_str().unwrap(), line["text"].as_str().unwrap())).collect()
}

#[tokio::test]
async fn a_chat_comes_back_as_it_was() {
    let hub = world().await;
    let file = hub.archive("anna", LOGINS).await;
    let todo = "assistant:todo";
    assert_eq!(lines(&file), [(todo, "What is due?"), (todo, "Ship the archive"), ("assistant", "Only the fern")]);
    assert_eq!(file["chat"]["tileChats"], json!([{ "widget": "todo", "title": "todo", "createdAt": NOW }]));
    assert_eq!(file["chat"]["sessions"].as_array().unwrap().iter().map(|kept| &kept["conversation"]).collect::<Vec<_>>(), [todo]);
    let line = &file["chat"]["messages"][2];
    assert_eq!((&line["routine"]["id"], line.get("id"), line.get("run")), (&json!("r1"), None, None));

    // What the account had goes.
    hub.has("club", tile_chat("old")).await;
    hub.has("club", Wish(json!({ "set": "old", "text": "Rhymes.", "at": NOW }))).await;
    assert_eq!(hub.clubs(file.clone(), true, LOGINS).await, Vec::<String>::new());
    let mut clubs = hub.archive("club", LOGINS).await;
    // The routine is another one here, which the routines' own part of the archive names alike.
    let routine = clubs["chat"]["messages"][2]["routine"]["id"].take();
    assert_ne!(routine, "r1");
    clubs["chat"]["messages"][2]["routine"]["id"] = "r1".into();
    assert_eq!(clubs, file);

    hub.acts_for("club").await;
    let chat = hub.reads(todo).await;
    assert_eq!(said(&chat), [("user", "What is due?"), ("agent", "Ship the archive")]);
    let message = &chat["messages"][0];
    assert!(message["id"].as_str().unwrap().starts_with("msg_") && message["run"].is_null(), "{message}");
}

#[tokio::test]
async fn a_copy_lets_nobody_in() {
    let hub = world().await;
    let file = hub.archive("anna", NOTHING).await;
    assert_eq!(file["chat"]["sessions"], json!([]));
    let paused = json!([{ "agent": "claude", "stay": "always", "signedInUntil": null, "counting": false, "paused": true, "pausedUntil": null }]);
    assert_eq!(file["agents"]["access"], paused);

    // One that says more than may be believed of it.
    let file = hub.archive("anna", LOGINS).await;
    hub.has("club", Internet(json!({ "assistant": "sites", "routine": "sites", "sites": ["club.example"] }))).await;
    assert_eq!(hub.clubs(file.clone(), false, NOTHING).await, ["the internet levels of the agents come back to their defaults"]);
    let clubs = hub.archive("club", LOGINS).await;
    assert_eq!((&clubs["chat"]["sessions"], &clubs["agents"]["access"], &clubs["agents"]["internet"]), (&json!([]), &paused, &Value::Null));
    assert_eq!((lines(&clubs), &clubs["agents"]["settings"]), (lines(&file), &file["agents"]["settings"]));
}

#[tokio::test]
async fn a_model_that_nobody_knows_here_falls_to_the_agents_own() {
    let hub = Hub::new().await;
    let mut file = hub.archive("anna", NOTHING).await;
    let setting = |model: Value, effort: Value| json!({ "model": model, "effort": effort });
    let given =
        json!({ "builder": setting(json!("opus"), json!("endless")), "assistant": setting(json!("--help me"), Value::Null), "routine": setting(json!("sonnet"), json!("low")) });
    file["agents"]["settings"] = json!([{ "agent": "claude", "settings": given }]);
    hub.clubs(file, false, NOTHING).await;
    let kept = hub.archive("club", NOTHING).await["agents"]["settings"][0]["settings"].clone();
    let none = setting(Value::Null, Value::Null);
    assert_eq!(kept, json!({ "builder": none, "assistant": none, "routine": given["routine"] }));
}

#[tokio::test]
async fn it_says_how_much_there_is_and_whose_time_is_over() {
    let hub = Hub::new().await;
    assert!(!about(&hub.archive("anna", LOGINS).await, NOW).is_content);
    let hub = world().await;
    let file = hub.archive("anna", LOGINS).await;
    let About { counts, told, is_content, .. } = about(&file, NOW);
    assert_eq!((counts, told, is_content), (vec![("chatMessages", json!(3))], vec![("loginsEnded", json!([]))], true));
    assert_eq!(about(&file, LATER).told, [("loginsEnded", json!(["claude"]))]);
}

#[tokio::test]
async fn what_no_hub_writes_is_refused() {
    let hub = world().await;
    let file = hub.archive("anna", LOGINS).await;
    let line = file["chat"]["messages"][1].clone();
    let with = |name: &str, value: Value| {
        let mut line = line.clone();
        line[name] = value;
        json!([line])
    };
    let picture = json!([{ "id": "up_1", "name": "x.png", "size": 1, "type": "image/png", "preview": "data:text/html;base64,PGI+" }]);
    for (name, value, why) in [
        ("notice", json!("other"), "chat.messages.0.notice: unknown variant `other`"),
        ("textSaid", json!({ "code": "no code" }), "it has what is not the code of a text"),
        ("attachments", picture, "it has what is not a preview the page makes"),
        ("offers", json!([{ "entry": "../x", "sentence": "" }]), "it offers what is not an entry of a library"),
        ("prepared", json!(["../x"]), "not a widget name"),
        ("next", json!(["two\nlines"]), "it has what is not a next step"),
        ("next", json!(["a", "b", "c", "d"]), "it has what is not a next step"),
        ("suggestion", json!({ "request": "x".repeat(2001) }), "its suggestion for the builder is too long"),
        ("text", json!("x".repeat(100_001)), "its text is too long"),
        ("conversation", json!("assistant:Bad Name"), "conversation is"),
        ("conversation", json!("assistant:gone"), "the chat names the tile chat of \"gone\", which is not in it"),
        ("contents", json!([{ "tile": "todo", "changes": null }]), "chat.messages.0: it has \"contents\", which no export writes"),
        ("proposed", json!([{ "id": 1, "tile": "todo" }]), "chat.messages.0: it has \"proposed\", which no export writes"),
        ("id", json!("msg_1"), "chat.messages.0: it has \"id\", which no export writes"),
        ("contents", json!([]), "chat.messages.0: it has \"contents\", which no export writes"),
        ("run", json!("run_1"), "chat.messages.0: it has \"run\", which no export writes"),
    ] {
        let said = wrong(&file, "/chat/messages", with(name, value));
        assert!(said.contains(why), "{name}: {said}");
    }
    // An older hub wrote what stands for nothing.
    let mut older = file.clone();
    older["chat"]["messages"] = with("next", json!([]));
    assert!(tilee_chat::archive().read(older).is_ok());

    let twice = |of: &Value| json!([of[0], of[0]]);
    let (chat, agents) = (&file["chat"], &file["agents"]);
    let session = |id: &str| json!([{ "conversation": "builder", "session": id, "fresh": false }]);
    for (at, value, why) in [
        ("/chat/tileChats", twice(&chat["tileChats"]), "the tile chat of \"todo\" twice"),
        ("/chat/tileChats", json!([]), "the chat names the tile chat of \"todo\", which is not in it"),
        ("/chat/sessions", twice(&chat["sessions"]), "the chat session \"assistant:todo\" twice"),
        ("/chat/sessions", session("-c"), "not a session id"),
        ("/chat/sessions", session(&"x".repeat(129)), "not a session id"),
        ("/chat/sessions/0/conversation", json!("somewhere"), "chat.sessions: conversation is"),
        ("/chat/wishes", twice(&chat["wishes"]), "the words for the assistant of \"\" twice"),
        ("/chat/wishes/0/text", json!("x".repeat(1001)), "not words on how an assistant should be"),
        ("/chat/wishes/0/text", json!("Short. "), "not words on how an assistant should be"),
        ("/chat/wishes/0/text", json!("Short.\n\n\nAnswers."), "not words on how an assistant should be"),
        ("/chat/wishes/0/text", json!("Short\u{202e}."), "not words on how an assistant should be"),
        ("/agents/chosen/agent", json!("cursor"), "agents.chosen.agent: not an agent"),
        ("/agents/chosen/by", json!("auto"), "agents.chosen.by: unknown variant `auto`"),
        ("/agents/chosen/by", Value::Null, "agents.chosen.by: "),
        ("/agents/settings", twice(&agents["settings"]), "the settings of the agent \"claude\" twice"),
        ("/agents/access", twice(&agents["access"]), "the access of the agent \"claude\" twice"),
        ("/agents/access/0/stay", json!(2), "a time to stay signed in"),
        ("/agents/internet/assistant", json!("everything"), "agents.internet.assistant: "),
        ("/agents/internet/sites", json!(["https://tilee.example"]), "is an address"),
        ("/agents/internet/sites", json!(vec!["tilee.example"; 51]), "agents.internet.sites: more than 50"),
    ] {
        let said = wrong(&file, at, value);
        assert!(said.contains(why), "{at}: {said}");
    }
}
