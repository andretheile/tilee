//! What the library does for the chat: a builder offers something of it instead of building, and the assistant follows
//! nothing from an idea that is gone.

use serde_json::{Value, json};
use tilee_gallery::{Subject, take_down};
use tilee_rules::hash::sha256;

use crate::hub::{Copy, Hub, OwnIdea, Runner};

const PLAYBOOK: &str = "# Runs\n\nAdd a run when I tell you of one.\n";

/// The run in which Anna's builder reads what she wrote, as her workspace is asked for it.
async fn builds(hub: &Hub, runner: &mut Runner<'_>) -> Value {
    let claude = json!({ "installed": true, "signedIn": true, "internetLevels": ["off", "search"], "separationRev": 1 });
    hub.does("bw_anna", "PUT", "/api/workspace/agents", json!({ "agents": { "claude": claude } })).await;
    hub.does("anna", "PUT", "/api/agents/active", json!({ "agent": "claude" })).await;
    let (status, answer) = hub.asks("anna", "POST", "/api/chat/messages", json!({ "text": "A tile for my runs", "conversation": "builder" })).await;
    assert_eq!(status, 202, "{answer}");
    let access = runner.asked("access-set").await;
    runner.says(&access, json!({ "ok": true })).await;
    runner.asked("agent-run").await
}

/// The last answer that Anna sees of her builder, once its run said this at its end.
async fn ends(hub: &Hub, run: &str, more: Value) -> Value {
    let mut end = json!({ "type": "end", "ok": true, "text": "" });
    end.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    hub.does("bw_anna", "POST", &format!("/api/workspace/runs/{run}/events"), json!({ "events": [end] })).await;
    hub.gets("anna", "/api/chat?conversation=builder").await["messages"].as_array().unwrap().last().unwrap().clone()
}

#[tokio::test]
async fn a_builder_offers_what_there_is_with_a_sentence_for_each() {
    let hub = Hub::new().await;
    let id = hub.offers("ben", "runs", &Copy::of("Runs")).await;
    let run = builds(&hub, &mut hub.runner("anna").await).await;
    let (token, run) = (run["runToken"].as_str().unwrap(), run["run"].as_str().unwrap());
    let cards = |cards: &[(&str, &str)]| json!({ "offers": cards.iter().map(|(entry, sentence)| json!({ "entry": entry, "sentence": sentence })).collect::<Vec<_>>() });
    let path = format!("/api/workspace/runs/{run}/offers");
    for (wrong, refused) in [
        (vec![], "400 invalid_body"),
        (vec![("st_todo", "x"); 4], "400 invalid_body"),
        (vec![("st_todo", "x"); 2], "400 invalid_body"),
        (vec![("st_todo", " \n")], "400 invalid_body"),
        (vec![("st_nothing", "x")], "404 unknown_entry"),
        (vec![("no-id", "x")], "404 unknown_entry"),
    ] {
        assert_eq!(hub.refuses(token, "POST", &path, cards(&wrong)).await, refused, "{wrong:?}");
    }
    assert_eq!(hub.refuses(token, "POST", "/api/workspace/runs/run_other/offers", cards(&[("st_todo", "x")])).await, "404 unknown_run");
    for who in ["anna", "bw_anna", "rt_assistant"] {
        assert_eq!(hub.asks(who, "POST", &path, cards(&[("st_todo", "x")])).await.0, 403, "{who}");
    }

    let long = format!("<b>Fits</b> {}well.", "very ".repeat(100));
    let offered = hub.does(token, "POST", &path, cards(&[(&id, &long), ("st_todo", "A plain list.\nWith\u{2028}lines.")])).await;
    assert_eq!((offered["offers"][0]["sentence"].as_str().unwrap().len(), &offered["offers"][1]), (300, &json!({ "entry": "st_todo", "sentence": "A plain list. With lines." })));
    let last = ends(&hub, run, json!({})).await;
    assert_eq!((&last["textSaid"]["code"], &last["offers"]), (&json!("chat.offers_only"), &offered["offers"]));
}

#[tokio::test]
async fn a_builder_says_which_tiles_it_changed_that_others_get_too() {
    let hub = Hub::new().await;
    for tile in ["runs", "gone"] {
        hub.offers("anna", tile, &Copy::of("Runs")).await;
    }
    hub.sql("UPDATE library_entries SET removed_at = '2026-12-24T12:00:00.000Z' WHERE widget = 'gone'").await;
    let run = builds(&hub, &mut hub.runner("anna").await).await;
    let last = ends(&hub, run["run"].as_str().unwrap(), json!({ "text": "Done.", "widgets": ["clock", "runs", "gone"] })).await;
    assert_eq!((&last["text"], &last["changedOffered"]), (&json!("Done."), &json!(["runs"])));
}

#[tokio::test]
async fn the_assistant_follows_nothing_from_an_idea_that_was_taken_down() {
    let hub = Hub::with(OwnIdea::new(1, &[("playbook.md", PLAYBOOK)]).path()).await;
    let mut runner = hub.runner("ben").await;
    let taken = hub.takes(&mut runner, "gi_product_runs", json!({ "version": 1, "playbook": sha256(PLAYBOOK) })).await;
    let manifest = taken["files"].as_array().unwrap().iter().find(|file| file["path"] == "widget.json").unwrap()["content"].as_str().unwrap();
    hub.has_board_with("ben", &[("runs", manifest.parse().unwrap())], &[("runs", PLAYBOOK)]).await;
    let stand = async || {
        let playbook = hub.gets("ben", "/api/playbooks").await["playbooks"][0].clone();
        (playbook["state"].clone(), playbook["taken"]["stopped"].clone())
    };
    assert_eq!(stand().await, (json!("on"), Value::Null));
    take_down(&hub.kit, Subject::Shown("gi_product_runs".parse().unwrap())).await.unwrap();
    // An administrator's command is another process, so the chat looks from time to time.
    hub.chat.ideas_changed();
    hub.until(async || stand().await == (json!("off"), json!("hidden"))).await;
}
