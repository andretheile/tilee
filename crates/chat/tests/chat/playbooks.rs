//! What the assistant follows for a tile, and how its person switches that off and on.

use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{Value, json};
use tilee_chat::{Came, FromIdea, Idea, Playbook};
use tilee_kit::Answer;
use tilee_rules::hash::sha256;

use crate::hub::{Hub, NOW, Page};

const TEXT: &str = "Look twice.\n";
const OTHER: &str = "Look once.\n";
const TODO: &str = "/api/playbooks/todo";

/// Anna's board with instructions for her tile `todo`, and her workspace, which is there.
async fn world() -> (Hub, Page) {
    // Nobody waits for an answer to a trigger in vain here.
    let hub = Hub::with_waits(&[("trigger", 60_000)]).await;
    hub.has_board(json!([]), &["todo"]).await;
    let runner = hub.runner().await;
    (hub, runner)
}

impl Hub {
    /// Anna's workspace has these instructions for `todo` from now on.
    async fn has_playbook(&self, text: Option<&str>) {
        self.has_board_with(json!([]), text.map(|text| ("todo", text))).await;
        self.kit.work.settled().await;
    }

    /// What Anna reads of the instructions for `todo`.
    async fn todo(&self) -> Value {
        let (_, answer) = self.asks("GET", "/api/playbooks", Value::Null).await;
        answer["playbooks"].as_array().unwrap().iter().find(|playbook| playbook["widget"] == "todo").cloned().unwrap_or_default()
    }

    /// Whether they are on, and whether that is still coming.
    async fn stand(&self) -> (String, bool) {
        let todo = self.todo().await;
        (todo["state"].as_str().unwrap().to_owned(), todo["pending"].as_bool().unwrap())
    }

    /// Anna's workspace says how a switch went.
    async fn switched(&self, asked: &Value, ok: bool) {
        self.answers(asked, ok, "").await;
        self.kit.work.settled().await;
    }

    /// Anna switches them off, and her workspace deletes them.
    async fn switches_off(&self, runner: &mut Page) {
        assert_eq!(self.asks("PUT", TODO, off()).await.0, 202);
        self.has_playbook(None).await;
        self.switched(&runner.hears().await, true).await;
        assert_eq!(self.stand().await, ("off".into(), false));
    }

    /// The gallery says something of the instructions for `todo`.
    async fn comes(&self, came: Came<'static>) {
        let chat = self.chat.clone();
        self.kit.change_all(move |everyone| chat.playbook_came(everyone, "anna", "todo", came)).await.unwrap();
        self.kit.work.settled().await;
    }

    async fn known(&self) -> Playbook {
        let chat = self.chat.clone();
        self.kit.look_at_all(move |everyone| chat.playbook_of(everyone, "anna", "todo")).await.unwrap()
    }
}

fn off() -> Value {
    json!({ "on": false })
}

fn on(text: &str) -> Value {
    json!({ "on": true, "sha": sha256(text) })
}

/// Shown to Anna as the first version of an idea.
fn shown(is_agreed: bool) -> Came<'static> {
    static SHA: LazyLock<String> = LazyLock::new(|| sha256(TEXT));
    Came::Shown { idea: "gi_product_todo", version: 1, text: TEXT, sha256: &SHA, is_agreed }
}

#[tokio::test]
async fn they_are_switched_off_and_on_again_as_their_person_read_them() {
    let (hub, mut runner) = world().await;
    let mut read = json!({
        "widget": "todo", "title": "To do", "state": "on", "pending": false, "text": TEXT, "sha256": sha256(TEXT), "offSince": null, "rewritten": false, "taken": null,
    });
    assert_eq!(hub.todo().await, read);
    let mut page = hub.page_of("playbooks");

    // Off is so at once; the workspace is asked to delete them, once.
    let (status, answer) = hub.asks("PUT", TODO, off()).await;
    (read["state"], read["pending"], read["offSince"]) = ("off".into(), true.into(), NOW.into());
    assert_eq!((status, &answer["playbook"]), (202, &read));
    let asked = runner.hears().await;
    assert_eq!(asked, json!({ "id": answer["trigger"], "type": "playbook-set", "widget": "todo", "on": false }));
    assert_eq!(hub.asks("PUT", TODO, off()).await, (202, json!({ "playbook": read, "trigger": null })));
    hub.has_playbook(None).await;
    hub.switched(&asked, true).await;
    read["pending"] = false.into();
    assert_eq!(hub.todo().await, read);
    assert_eq!(hub.asks("PUT", TODO, off()).await, (200, json!({ "playbook": read, "trigger": null })));

    // On is so once the workspace has them again.
    let (status, answer) = hub.asks("PUT", TODO, on(TEXT)).await;
    (read["state"], read["pending"], read["offSince"]) = ("on".into(), true.into(), Value::Null);
    assert_eq!((status, &answer["playbook"]), (202, &read));
    let asked = runner.hears().await;
    assert_eq!(asked, json!({ "id": answer["trigger"], "type": "playbook-set", "widget": "todo", "on": true, "text": TEXT, "sha256": sha256(TEXT) }));
    for switch in [off(), on(TEXT)] {
        assert_eq!(hub.refused("PUT", TODO, switch).await, (409, "playbook_busy".into()));
    }
    hub.has_playbook(Some(TEXT)).await;
    hub.switched(&asked, true).await;
    read["pending"] = false.into();
    assert_eq!(hub.todo().await, read);
    assert!(!page.heard().await.is_empty(), "her other pages hear of it");
    assert_eq!(runner.heard().await, [json!(null); 0]);
}

#[tokio::test]
async fn what_the_workspace_cannot_switch_on_stays_off() {
    let (hub, mut runner) = world().await;
    hub.switches_off(&mut runner).await;
    assert_eq!(hub.asks("PUT", TODO, on(TEXT)).await.0, 202);
    hub.switched(&runner.hears().await, false).await;
    assert_eq!(hub.stand().await, ("off".into(), false));

    drop(runner);
    hub.kit.work.settled().await;
    assert_eq!(hub.refused("PUT", TODO, on(TEXT)).await, (409, "workspace_offline".into()));
    assert_eq!(hub.stand().await, ("off".into(), false));
}

#[tokio::test]
async fn an_absent_workspace_is_asked_when_it_is_back() {
    let hub = Hub::new().await;
    hub.has_board(json!([]), &["todo"]).await;
    for (switch, status) in [(off(), 202), (on(TEXT), 200), (off(), 202)] {
        // What their person takes back before it was asked for is nothing to wait for.
        let (answered, answer) = hub.asks("PUT", TODO, switch).await;
        assert_eq!((answered, &answer["trigger"]), (status, &Value::Null));
    }
    // Even after a new start.
    let mut runner = hub.again().await.runner().await;
    assert_eq!(runner.hears().await["on"], false);
}

#[tokio::test]
async fn the_assistant_begins_nothing_while_it_could_still_follow_them() {
    let (hub, mut runner) = world().await;
    hub.asks("PUT", TODO, off()).await;
    let asked = runner.hears().await;
    let waits = hub.writes("assistant", "What is due?").await;
    assert_eq!(waits["run"]["status"], "queued");
    hub.kit.work.settled().await;
    assert!(runner.heard().await.is_empty());
    // The builder may go on.
    hub.writes("builder", "Another colour").await;
    let builds = runner.hears().await;
    assert_eq!(builds["mode"], "builder");
    hub.ends(builds["run"].as_str().unwrap(), "Done.").await;

    hub.has_playbook(None).await;
    hub.switched(&asked, true).await;
    assert_eq!(runner.hears().await["run"], waits["run"]["id"]);
}

#[tokio::test]
async fn what_the_builder_writes_again_stays_off_and_is_what_its_person_reads() {
    let (hub, mut runner) = world().await;
    hub.switches_off(&mut runner).await;

    hub.has_playbook(Some(OTHER)).await;
    let todo = hub.todo().await;
    assert_eq!((&todo["text"], &todo["state"], &todo["pending"], &todo["rewritten"]), (&json!(OTHER), &json!("off"), &json!(true), &json!(true)));
    let asked = runner.hears().await;
    assert_eq!((&asked["type"], &asked["on"]), (&json!("playbook-set"), &json!(false)));
    hub.has_playbook(None).await;
    hub.switched(&asked, true).await;
    // Only what they read is switched on.
    assert_eq!(hub.refused("PUT", TODO, on(TEXT)).await, (409, "changed".into()));
    assert_eq!(hub.asks("PUT", TODO, on(OTHER)).await.0, 202);
}

#[tokio::test]
async fn a_text_that_could_hide_something_is_neither_shown_nor_switched_on() {
    let (hub, mut runner) = world().await;
    let hides = "Look <!-- away -->.\n";
    hub.has_playbook(Some(hides)).await;
    assert_eq!(hub.todo().await["text"], Value::Null);
    hub.switches_off(&mut runner).await;
    assert_eq!(hub.refused("PUT", TODO, on(hides)).await, (409, "playbook_broken".into()));
}

#[tokio::test]
async fn only_a_tile_that_has_some_can_be_switched() {
    let (hub, mut runner) = world().await;
    assert_eq!(hub.refused("PUT", "/api/playbooks/notes", off()).await, (404, "no_playbook".into()));
    assert_eq!(hub.refused("PUT", TODO, on(TEXT)).await, (404, "no_playbook".into()), "they are on");
    assert_eq!(hub.refused("PUT", "/api/playbooks/To%20do", off()).await, (400, "invalid_widget_name".into()));
    assert_eq!(hub.refused("PUT", TODO, json!({ "on": true })).await, (400, "invalid_body".into()));
    // With the tile goes what was said of it.
    hub.switches_off(&mut runner).await;
    hub.puts("/api/workspace/snapshot/draft", json!({ "commit": "abc1235", "files": { "board.json": r#"{"version":1,"title":"Annas","pinned":[]}"# } })).await;
    hub.has_playbook(Some(TEXT)).await;
    assert_eq!(hub.stand().await, ("on".into(), false));
}

#[tokio::test]
async fn nobody_but_their_person_reads_them() {
    let (hub, _runner) = world().await;
    for token in ["bw_anna", "bw_club"] {
        assert_eq!(hub.gets(token, "/api/playbooks").await.0, 403);
    }
    hub.has_board(json!([]), &["todo", "notes"]).await;
    hub.asks("PUT", TODO, off()).await;
    let (_, board) = hub.asks("GET", "/api/board?view=draft", Value::Null).await;
    let marks = ["extra", "notes", "todo"].map(|tile| &board["widgets"][tile]["playbook"]);
    assert_eq!(marks, [&Value::Null, &json!("on"), &json!("off")]);
}

#[tokio::test]
async fn one_from_the_gallery_is_followed_if_its_person_agreed() {
    let (hub, mut runner) = world().await;
    let from = Some(FromIdea { idea: "gi_product_todo".into(), version: 1, text: TEXT.into(), sha256: sha256(TEXT) });
    hub.comes(shown(true)).await;
    assert_eq!(hub.known().await, Playbook { from: from.clone(), off: None, is_switching: false });
    assert_eq!(hub.todo().await["taken"], json!({ "entry": "gi_product_todo", "version": 1, "agreedAt": NOW, "edited": false, "stopped": null, "hidden": false }));
    // What the builder makes of it is their own.
    hub.has_playbook(Some(OTHER)).await;
    assert_eq!(hub.todo().await["taken"]["edited"], true);

    // Said no to: off from the beginning, and the workspace never had it.
    hub.has_playbook(None).await;
    hub.comes(shown(false)).await;
    assert_eq!(hub.known().await, Playbook { from: from.clone(), off: Some((TEXT.into(), sha256(TEXT))), is_switching: false });
    let todo = hub.todo().await;
    assert_eq!((&todo["state"], &todo["pending"], &todo["taken"]["agreedAt"]), (&json!("off"), &json!(false), &Value::Null));
    hub.asks("PUT", TODO, on(TEXT)).await;
    hub.switched(&runner.hears().await, true).await;
    hub.has_playbook(Some(TEXT)).await;
    assert_eq!(hub.todo().await["taken"]["agreedAt"], NOW);

    // A newer version with the same, and then one without.
    hub.comes(Came::Same { version: 2 }).await;
    assert_eq!(hub.known().await.from, from.map(|from| FromIdea { version: 2, ..from }));
    hub.comes(Came::Without { is_own: false }).await;
    assert_eq!(hub.known().await, Playbook::default());
}

#[tokio::test]
async fn one_whose_idea_is_gone_or_hidden_goes_off_by_itself() {
    let (hub, mut runner) = world().await;
    let stands = Arc::new(Mutex::new(Idea::Listed));
    let asked = Arc::clone(&stands);
    hub.chat.asks_ideas(move |_, idea| -> Answer<Idea> {
        assert_eq!(idea, "gi_product_todo");
        Ok(*asked.lock().unwrap())
    });
    hub.comes(shown(true)).await;
    hub.chat.ideas_changed();
    hub.kit.work.settled().await;
    assert_eq!(hub.stand().await, ("on".into(), false));

    *stands.lock().unwrap() = Idea::Hidden;
    hub.chat.ideas_changed();
    let asked = runner.hears().await;
    assert_eq!((&asked["type"], &asked["on"]), (&json!("playbook-set"), &json!(false)));
    hub.has_playbook(None).await;
    hub.switched(&asked, true).await;
    let taken = hub.todo().await["taken"].clone();
    assert_eq!((&taken["stopped"], &taken["hidden"]), (&json!("hidden"), &json!(true)));
    let (_, notices) = hub.asks("GET", "/api/notices", Value::Null).await;
    let notice = &notices["notices"][0];
    assert_eq!((&notice["key"], &notice["group"]), (&json!(format!("playbook-stopped:todo:{NOW}")), &json!("new")));
    assert_eq!((&notice["kind"], &notice["tile"], &notice["why"]), (&json!("playbook-stopped"), &json!({ "widget": "todo", "title": "To do" }), &json!("hidden")));
    assert_eq!(hub.refused("PUT", TODO, on(TEXT)).await, (409, "playbook_hidden".into()));

    // Listed again, it is their choice; and one that was dropped may stay on if they want so.
    *stands.lock().unwrap() = Idea::Listed;
    hub.asks("PUT", TODO, on(TEXT)).await;
    hub.has_playbook(Some(TEXT)).await;
    hub.switched(&runner.hears().await, true).await;
    assert_eq!(hub.todo().await["taken"]["stopped"], Value::Null);
}
