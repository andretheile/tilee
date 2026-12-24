//! Single notes that people show each other. First the rules of who sees what, each by itself; then what the owner does with
//! what they show, what the reader says to it, the limits, and what is kept.
//!
//! Anna shows; Ben and Carl look. Every note that somebody must not see holds a word of its own, in capitals, which is looked
//! for in all that they are answered.

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tilee_chat::Ended;
use tilee_kit::Deleting;

use crate::hub::Hub;
use crate::workspace::{Folder, Workspace, note_page};

const NOTHING: Value = Value::Null;
const TRIP: &str = "lindau.md";
const HOTEL: &str = "hotel.md";
const TRAIN: &str = "f-train001";
const SLEDGE: &str = "f-sledge01";
const HUT: &str = "f-hotel001";

struct World {
    hub: Hub,
    anna: Workspace,
}

fn files() -> Arc<Mutex<Folder>> {
    let trip = [
        "2026-12-01: The train leaves at nine. [[p-hotel001|where we STAY]] <!-- f-train001 you -->",
        "2026-12-02: Bring the red sledge. <!-- f-sledge01 mail - other -->",
        "2026-12-03: The present is in the CELLAR. <!-- f-gift0001 you -->",
        "2026-12-04: Aunt Eva has the FLU. <!-- f-flu00001 you -->",
    ];
    Folder::of(&[
        (TRIP, note_page("p-lindau01", "Christmas in Lindau", "Three days by the lake.", &trip)),
        (HOTEL, note_page("p-hotel001", "Hotel SEEHOF", "Two rooms.", &["2026-12-01: Costs 412 euros. <!-- f-hotel001 you -->"])),
        ("doctor.md", note_page("p-doctor01", "DOCTOR", "", &["2026-12-05: Next visit soon. <!-- f-doctor01 you -->"])),
    ])
}

fn is_told(answer: &Value, words: &[&str]) -> bool {
    let answer = answer.to_string();
    words.iter().any(|word| answer.contains(word))
}

impl World {
    async fn new() -> Self {
        let hub = Hub::empty().await;
        let anna = Workspace::opens(&hub, "anna", files()).await;
        hub.told();
        Self { hub, anna }
    }

    /// Ben looks at the train and the sledge.
    async fn with_ben() -> Self {
        let world = Self::new().await;
        world.show("ben", &[TRAIN, SLEDGE]).await;
        world.says("ben", "look").await;
        world.hub.told();
        world
    }

    async fn page(&self, file: &str) -> Value {
        self.hub.does("anna", "POST", "/api/notes/page", json!({ "set": null, "path": file })).await
    }

    /// Anna's page as it stands for the one person who sees something of it: the older words that they still see.
    async fn stands(&self, file: &str) -> Value {
        let [reader] = &self.page(file).await["readers"].as_array().unwrap().clone()[..] else { panic!("not one") };
        json!([reader["head"], reader["facts"]])
    }

    /// Anna shows the page as it is now to somebody, as its window does.
    async fn shows(&self, person: &str, file: &str, facts: &[&str], beside: Option<bool>) -> (u16, Value) {
        let sha = self.page(file).await["page"]["sha"].clone();
        let mut show = json!({ "set": null, "path": file, "sha": sha, "person": person, "facts": facts });
        if let Some(head) = beside {
            show["beside"] = json!({ "head": head });
        }
        self.hub.asks("anna", "POST", "/api/notes/show", show).await
    }

    async fn show(&self, person: &str, facts: &[&str]) -> Value {
        let (status, answer) = self.shows(person, if facts == [HUT] { HOTEL } else { TRIP }, facts, None).await;
        assert_eq!(status, 200, "{answer}");
        answer
    }

    async fn refuses(&self, person: &str, file: &str, facts: &[&str]) -> String {
        let (status, answer) = self.shows(person, file, facts, None).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or("done"))
    }

    async fn unshow(&self, person: &str, entry: Option<&str>) {
        self.hub.does("anna", "POST", "/api/notes/unshow", json!({ "person": person, "entry": entry })).await;
    }

    async fn change(&self, change: Value) -> Value {
        self.hub.does("anna", "POST", "/api/notes/change", json!({ "set": null, "change": change })).await
    }

    /// Anna writes in the text of a page herself.
    async fn writes(&self, file: &str, from: &str, to: &str) {
        let page = self.page(file).await["page"].clone();
        let text = page["text"].as_str().unwrap();
        assert!(text.contains(from), "{text}");
        self.change(json!({ "do": "text", "path": file, "sha": page["sha"], "text": text.replacen(from, to, 1) })).await;
    }

    /// How a change or an answer names a fact.
    async fn fact(&self, id: &str) -> Value {
        let page = self.page(TRIP).await;
        let fact = page["page"]["parts"].as_array().unwrap().iter().map(|part| &part["fact"]).find(|fact| fact["id"] == id).unwrap().clone();
        json!({ "id": id, "sha": fact["sha"] })
    }

    /// Her assistant changes files, and its run is over.
    async fn assistant(&self, edits: &[(&str, &str, &str)]) {
        for (file, from, to) in edits {
            self.anna.edits(file, from, to);
        }
        self.run_ends().await;
    }

    async fn run_ends(&self) {
        let run = json!({ "id": "run_1", "conversation": "assistant", "origin": "chat", "status": "done", "agent": "claude", "startedAt": null, "endedAt": null, "error": null });
        self.hub.kit.tell(&Ended { account: "anna".into(), run: serde_json::from_value(run).unwrap(), answer: None, failure: None, told_on: Vec::new() });
        self.hub.settles().await;
    }

    async fn says(&self, who: &str, answer: &str) -> Value {
        self.hub.does(who, "PUT", "/api/shown-notes/anna", json!({ "answer": answer })).await
    }

    async fn shown(&self, who: &str) -> Value {
        self.hub.does(who, "GET", "/api/shown-notes", NOTHING).await
    }

    /// What somebody sees of all notes: `Christmas in Lindau: The train leaves at nine. | …`.
    async fn sees(&self, who: &str) -> Vec<String> {
        let shown = self.shown(who).await;
        let pages = shown["from"].as_array().unwrap().iter().flat_map(|from| from["pages"].as_array().unwrap());
        let page = |page: &Value| {
            let facts: Vec<_> = page["facts"].as_array().unwrap().iter().map(|fact| fact["text"].as_str().unwrap()).collect();
            format!("{}: {}", page["title"].as_str().unwrap(), facts.join(" | "))
        };
        pages.map(page).collect()
    }

    /// The links that Ben has of the train.
    async fn links(&self) -> Value {
        let shown = self.shown("ben").await;
        let pages = shown["from"][0]["pages"].as_array().unwrap();
        pages.iter().find(|page| page["id"] == "p-lindau01").unwrap()["facts"][0]["links"].clone()
    }

    async fn copies(&self) -> usize {
        self.hub.kit.look("anna", |own| Ok(own.shown()?.len())).await.unwrap()
    }
}

const TRAIN_AND_SLEDGE: [&str; 1] = ["Christmas in Lindau: The train leaves at nine. | Bring the red sledge."];

#[tokio::test]
async fn without_a_right_nobody_but_the_owner_sees_a_note() {
    let world = World::new().await;
    let readers = json!({ "readers": [{ "handle": "ben", "name": "Ben", "head": null, "facts": { TRAIN: null, SLEDGE: null } }] });
    assert_eq!(world.show("ben", &[TRAIN, SLEDGE]).await, readers);
    world.says("ben", "look").await;
    // Not how many more there are, whose words they were, or which file it is.
    let fact = |id: &str, date: &str, text: &str| json!({ "id": id, "date": date, "text": text, "links": [] });
    let page = json!({
        "id": "p-lindau01", "title": "Christmas in Lindau", "kind": "plan", "about": "Three days by the lake.",
        "facts": [fact(TRAIN, "2026-12-01", "The train leaves at nine."), fact(SLEDGE, "2026-12-02", "Bring the red sledge.")],
    });
    assert_eq!(world.shown("ben").await, json!({ "offers": [], "from": [{ "owner": { "handle": "anna", "name": "Anna" }, "pages": [page] }], "never": [] }));
    assert_eq!(world.shown("carl").await, json!({ "offers": [], "from": [], "never": [] }));

    // What her assistant notes on the page that he sees is hers, and so is what she writes there.
    world.assistant(&[(TRIP, "- 2026-12-04", "- 2026-12-22: SOCKS for Ben. <!-- f-socks001 -->\n- 2026-12-04")]).await;
    world.writes(TRIP, "- 2026-12-04", "- 2026-12-22: BOOKS for Ben. <!-- f-books001 you -->\n- 2026-12-04").await;
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
    assert_eq!(world.stands(TRIP).await, json!([null, { TRAIN: null, SLEDGE: null }]));
}

#[tokio::test]
async fn a_right_opens_no_page_that_a_note_leads_to() {
    let world = World::new().await;
    world.show("ben", &[TRAIN]).await;
    world.says("ben", "look").await;
    assert_eq!(world.links().await, json!([]));
    // That it is shown to somebody else changes nothing for him.
    world.show("carl", &[HUT]).await;
    assert_eq!(world.links().await, json!([]));
    world.show("ben", &[HUT]).await;
    assert_eq!(world.links().await, json!([{ "to": "p-hotel001", "why": "where we STAY", "needs": false }]));
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: The train leaves at nine.", "Hotel SEEHOF: Costs 412 euros."]);
    world.unshow("ben", Some("p-hotel001")).await;
    assert_eq!(world.links().await, json!([]));
}

#[tokio::test]
async fn a_right_is_to_the_words_that_the_owner_saw() {
    let world = World::with_ben().await;
    world.assistant(&[(TRIP, "The train leaves at nine.", "Eva is ILL again."), (TRIP, "title: Christmas in Lindau", "title: SURPRISE for Ben")]).await;
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
    // Anna is told on the page, and that there is one.
    let head = json!({ "title": "Christmas in Lindau", "kind": "plan", "about": "Three days by the lake." });
    assert_eq!(world.stands(TRIP).await, json!([head, { TRAIN: "The train leaves at nine.", SLEDGE: null }]));
    let list = world.hub.does("anna", "POST", "/api/notes/list", json!({ "set": null })).await;
    assert_eq!((list["outline"]["entries"].as_array().unwrap().len(), &list["outline"]["older"]), (3, &json!([TRIP])));

    // Her yes is to what she has before her, and not to what came since.
    let sha = world.page(TRIP).await["page"]["sha"].clone();
    world.anna.edits(TRIP, "Eva is ILL again.", "Eva is VERY ill.");
    let late = json!({ "set": null, "path": TRIP, "sha": sha, "person": "ben", "facts": [TRAIN, SLEDGE] });
    assert_eq!(world.hub.refuses("anna", "POST", "/api/notes/show", late).await, "409 notes_changed");
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
    world.show("ben", &[TRAIN, SLEDGE]).await;
    assert_eq!(world.sees("ben").await, ["SURPRISE for Ben: Eva is VERY ill. | Bring the red sledge."]);
    assert_eq!(world.hub.does("anna", "POST", "/api/notes/list", json!({ "set": null })).await["outline"].get("older"), None);
}

#[tokio::test]
async fn an_id_at_another_text_opens_nothing() {
    let world = World::with_ben().await;
    // The shown note's id at the text of another one, which waits like every change of the assistant's.
    world.assistant(&[(TRIP, TRAIN, "f-train002"), (TRIP, "f-gift0001", TRAIN)]).await;
    world.writes(TRIP, "FLU", "flu").await;
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);

    // At two texts it names the first one. Anna deletes that in the page's text: the other one has the id now, and is not
    // shown.
    world.anna.has(TRIP, &files().lock().unwrap().files[TRIP]);
    world.show("ben", &[TRAIN, SLEDGE]).await;
    world.anna.edits(TRIP, "- 2026-12-04", &format!("- 2026-12-04: The CODE is 7731. <!-- {TRAIN} -->\n- 2026-12-04"));
    let first = world.anna.file(TRIP).lines().find(|line| line.contains("at nine")).unwrap().to_owned() + "\n";
    world.writes(TRIP, &first, "").await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge."]);
    assert_eq!(world.stands(TRIP).await, json!([null, { SLEDGE: null }]));

    // On another page it is gone from the one where it was shown.
    world.assistant(&[(TRIP, SLEDGE, "f-other001"), ("doctor.md", "f-doctor01", SLEDGE)]).await;
    assert_eq!(world.shown("ben").await, json!({ "offers": [], "from": [], "never": [] }));
    assert_eq!(world.copies().await, 0);
}

#[tokio::test]
async fn notes_are_shown_to_single_people_only() {
    let world = World::new().await;
    world.hub.sql("INSERT INTO users (id, handle, name, password, created_at, kind) VALUES ('club', 'club', 'Club', '', '2026-01-01T00:00:00.000Z', 'page')").await;
    for (person, why) in
        [("nobody", "404 unknown_user"), ("club", "404 unknown_user"), ("*", "404 unknown_user"), ("ben@example.org", "404 other_server"), ("anna", "400 own_notes")]
    {
        assert_eq!(world.refuses(person, TRIP, &[TRAIN]).await, why, "{person}");
    }
    assert_eq!(world.hub.count("SELECT COUNT(*) FROM entry_shares").await, 0);
    assert_eq!(world.refuses("@ben@tilee.example", TRIP, &[TRAIN]).await, "200 done");
    // It is their owner's own page that shows them or ends that.
    let show = json!({ "set": null, "path": TRIP, "sha": "a".repeat(64), "person": "ben", "facts": [TRAIN] });
    for who in ["bw_anna", "br_anna_board", ""] {
        let status = if who.is_empty() { "401 not_signed_in" } else { "403 token_not_allowed" };
        for (method, path, body) in [
            ("POST", "/api/notes/show", show.clone()),
            ("POST", "/api/notes/unshow", json!({ "person": "ben", "entry": null })),
            ("GET", "/api/notes/shown", NOTHING),
            ("GET", "/api/shown-notes", NOTHING),
            ("PUT", "/api/shown-notes/anna", json!({ "answer": "look" })),
        ] {
            assert_eq!(world.hub.refuses(who, method, path, body).await, status, "{who} {method} {path}");
        }
    }
    world.hub.does("carl", "POST", "/api/notes/unshow", json!({ "person": "ben", "entry": null })).await;
    assert_eq!(world.shown("ben").await["offers"][0]["pages"], 1);
    // A board on the hub has no assistant that noted anything.
    world.hub.sql("UPDATE users SET workspace_mode = 'hub' WHERE id = 'carl'").await;
    assert_eq!(world.hub.refuses("carl", "POST", "/api/notes/list", json!({ "set": null })).await, "404 no_notes");
}

#[tokio::test]
async fn what_the_owner_changes_is_passed_on_and_what_waits_beside_it_is_not() {
    let world = World::with_ben().await;
    world.show("carl", &[SLEDGE]).await;
    world.says("carl", "look").await;
    world.assistant(&[(TRIP, "Bring the red sledge.", "Bring the DOG.")]).await;
    world.hub.told();
    let changed = world.change(json!({ "do": "change", "path": TRIP, "fact": world.fact(TRAIN).await, "text": "The train leaves at ten." })).await;
    let older = "Bring the red sledge.";
    assert_eq!(
        changed["readers"],
        json!([
            { "handle": "ben", "name": "Ben", "head": null, "facts": { TRAIN: null, SLEDGE: older } },
            { "handle": "carl", "name": "Carl", "head": null, "facts": { SLEDGE: older } },
        ])
    );
    assert_eq!(world.hub.told(), ["anna: shown-notes", "ben: notices", "ben: shown-notes"]);
    // The changed note has today's date.
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge. | The train leaves at ten."]);
    assert_eq!(world.sees("carl").await, ["Christmas in Lindau: Bring the red sledge."]);

    // Two people can see two versions of a note while the newer one waits.
    world.writes(TRIP, "Christmas in Lindau", "Christmas by the lake").await;
    world.show("carl", &[SLEDGE]).await;
    assert_eq!(world.sees("ben").await, ["Christmas by the lake: Bring the red sledge. | The train leaves at ten."]);
    assert_eq!(world.sees("carl").await, ["Christmas by the lake: Bring the DOG."]);
}

#[tokio::test]
async fn of_one_note_only_what_the_owner_changed_in_it_is_passed_on() {
    let world = World::with_ben().await;
    world.anna.has("hut.md", &note_page("p-hut00001", "Hut", "", &["2026-12-01: Has a stove. <!-- f-hut00001 you -->"]));
    let sha = world.page("hut.md").await["page"]["sha"].clone();
    world.hub.does("anna", "POST", "/api/notes/show", json!({ "set": null, "path": "hut.md", "sha": sha, "person": "ben", "facts": ["f-hut00001"] })).await;
    let because = "[[p-hotel001|where we STAY]] [[hut|because Eva is ILL]]";
    world.assistant(&[(TRIP, "[[p-hotel001|where we STAY]]", because), (TRIP, "Three days by the lake.", "Without Eva, who is ILL.")]).await;
    world.change(json!({ "do": "change", "path": TRIP, "fact": world.fact(TRAIN).await, "text": "The train leaves at ten." })).await;
    world.writes(TRIP, "title: Christmas in Lindau", "title: Christmas by the lake").await;
    let shown = world.shown("ben").await;
    assert!(!is_told(&shown, &["ILL"]), "{shown}");
    assert!(is_told(&shown, &["Christmas by the lake"]) && is_told(&shown, &["Three days by the lake."]) && is_told(&shown, &["at ten."]));
    // Anna is told that both wait, and her yes gives them.
    let head = json!({ "title": "Christmas by the lake", "kind": "plan", "about": "Three days by the lake." });
    assert_eq!(world.stands(TRIP).await, json!([head, { TRAIN: "The train leaves at ten.", SLEDGE: null }]));
    world.show("ben", &[TRAIN, SLEDGE]).await;
    assert_eq!(world.stands(TRIP).await, json!([null, { TRAIN: null, SLEDGE: null }]));
    assert!(is_told(&world.shown("ben").await, &["because Eva is ILL"]));
}

#[tokio::test]
async fn a_change_of_another_page_passes_nothing_on_that_an_assistant_wrote() {
    let world = World::with_ben().await;
    world.show("ben", &[HUT]).await;
    world.assistant(&[(TRIP, "The train leaves at nine.", "Eva is ILL again.")]).await;
    // Carl is shown the new words while Ben still sees the older ones.
    world.show("carl", &[TRAIN]).await;
    world.says("carl", "look").await;
    let hotel = world.page(HOTEL).await["page"]["sha"].clone();
    world.change(json!({ "do": "delete", "path": HOTEL, "sha": hotel })).await;
    assert_eq!((world.sees("ben").await, world.links().await), (TRAIN_AND_SLEDGE.map(str::to_owned).to_vec(), json!([])));
    assert_eq!(world.sees("carl").await, ["Christmas in Lindau: Eva is ILL again."]);
    // It is back, and who had the newest words has the link again once they see where it leads.
    world.change(json!({ "do": "text", "path": HOTEL, "sha": null, "text": files().lock().unwrap().files[HOTEL] })).await;
    let readers = world.page(TRIP).await["readers"].clone();
    assert_eq!(readers.as_array().unwrap().iter().map(|reader| reader["facts"][TRAIN].clone()).collect::<Vec<_>>(), [json!("The train leaves at nine."), NOTHING]);
    for who in ["ben", "carl"] {
        world.show(who, &[HUT]).await;
        assert!(is_told(&world.shown(who).await, &["where we STAY"]), "{who}");
    }
    assert!(!is_told(&world.shown("ben").await, &["ILL"]));
}

#[tokio::test]
async fn one_more_note_comes_beside_what_somebody_sees() {
    let world = World::with_ben().await;
    world.assistant(&[(TRIP, "Bring the red sledge.", "Bring the DOG."), (TRIP, "title: Christmas in Lindau", "title: SURPRISE")]).await;
    let (_, shown) = world.shows("ben", TRIP, &["f-flu00001"], Some(false)).await;
    let head = json!({ "title": "Christmas in Lindau", "kind": "plan", "about": "Three days by the lake." });
    assert_eq!(shown["readers"], json!([{ "handle": "ben", "name": "Ben", "head": head, "facts": { TRAIN: null, SLEDGE: "Bring the red sledge.", "f-flu00001": null } }]));
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: The train leaves at nine. | Bring the red sledge. | Aunt Eva has the FLU."]);
    // One yes is to one note.
    world.shows("ben", TRIP, &[SLEDGE], Some(false)).await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: The train leaves at nine. | Bring the DOG. | Aunt Eva has the FLU."]);
    world.shows("ben", TRIP, &[], Some(true)).await;
    assert_eq!(world.sees("ben").await, ["SURPRISE: The train leaves at nine. | Bring the DOG. | Aunt Eva has the FLU."]);
    // Without `beside` it is these and no others.
    world.show("ben", &[TRAIN]).await;
    assert_eq!(world.sees("ben").await, ["SURPRISE: The train leaves at nine."]);

    // A page's title alone is nothing that somebody new could be shown, and a new one sees it with the first note.
    assert_eq!(world.refuses("ben", TRIP, &[]).await, "400 invalid_body");
    assert_eq!(world.shows("carl", TRIP, &[], Some(true)).await.1["error"]["code"], "notes_changed");
    assert_eq!(world.refuses("carl", TRIP, &["f-nothing1"]).await, "409 notes_changed");
    world.shows("carl", TRIP, &[SLEDGE], Some(false)).await;
    world.says("carl", "look").await;
    assert_eq!(world.sees("carl").await, ["SURPRISE: Bring the DOG."]);
}

#[tokio::test]
async fn a_deleted_note_is_gone_for_everybody_at_once() {
    let world = World::with_ben().await;
    world.change(json!({ "do": "drop", "path": TRIP, "fact": world.fact(TRAIN).await })).await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge."]);
    // Another name for the file changes nothing, and a page goes with the last of its notes.
    let text = {
        let mut notes = world.anna.notes.lock().unwrap();
        let text = notes.files.remove(TRIP).unwrap();
        notes.files.insert("trip.md".to_owned(), text.clone());
        text
    };
    world.run_ends().await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge."]);
    world.hub.told();
    let sledge = text.lines().find(|line| line.contains("sledge")).unwrap();
    world.assistant(&[("trip.md", sledge, "")]).await;
    assert_eq!((world.sees("ben").await.len(), world.copies().await), (0, 0));
    assert_eq!(world.hub.told(), ["anna: shown-notes", "ben: notices", "ben: shown-notes"]);

    for change in [json!({ "do": "delete", "path": HOTEL, "sha": world.page(HOTEL).await["page"]["sha"] }), json!({ "do": "clear" })] {
        world.show("ben", &[HUT]).await;
        assert_eq!(world.sees("ben").await, ["Hotel SEEHOF: Costs 412 euros."]);
        world.change(change).await;
        assert!(world.sees("ben").await.is_empty());
        world.anna.has(HOTEL, &files().lock().unwrap().files[HOTEL]);
    }
    // What is back is not shown because it was once.
    world.run_ends().await;
    assert!(world.sees("ben").await.is_empty());
}

#[tokio::test]
async fn a_change_that_the_workspace_refuses_changes_nothing() {
    let world = World::with_ben().await;
    let sha = world.page(TRIP).await["page"]["sha"].clone();
    let delete = json!({ "set": null, "change": { "do": "delete", "path": TRIP, "sha": sha } });
    let refused = async |body: &Value| world.hub.refuses("anna", "POST", "/api/notes/change", body.clone()).await;
    world.anna.notes.lock().unwrap().is_working = true;
    assert_eq!(refused(&delete).await, "409 notes_working");
    world.anna.notes.lock().unwrap().is_working = false;
    // One that was made from an older page comes back with the page as it is.
    let late = json!({ "set": null, "change": { "do": "text", "path": TRIP, "sha": "a".repeat(64), "text": "" } });
    let (status, answer) = world.hub.asks("anna", "POST", "/api/notes/change", late).await;
    assert_eq!((status, &answer["error"]["code"], &answer["page"]["sha"], &answer["runs"]), (409, &json!("notes_changed"), &sha, &json!({})));
    assert_eq!(refused(&json!({ "set": null, "change": { "do": "delete", "path": "ghost.md", "sha": null } })).await, "404 notes_gone");
    for odd in [json!({ "change": { "do": "clear" } }), json!({ "set": null, "change": { "do": "burn" } }), json!({ "set": "../x", "change": { "do": "clear" } })] {
        assert_eq!(refused(&odd).await, "400 invalid_body", "{odd}");
    }
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
    // An answer that is none, as of somebody else's runner.
    world.anna.notes.lock().unwrap().says = Some(json!({ "page": { "text": 1 } }));
    assert_eq!(refused(&delete).await, "502 notes_unavailable");
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
    // One that says nothing of what others see does not know that it is still there.
    world.anna.notes.lock().unwrap().says = Some(json!({ "page": null }));
    world.hub.does("anna", "POST", "/api/notes/change", delete).await;
    assert!(world.sees("ben").await.is_empty());
}

#[tokio::test]
async fn an_owner_ends_what_they_show_without_their_workspace() {
    let world = World::with_ben().await;
    world.show("ben", &[HUT]).await;
    world.show("carl", &[TRAIN]).await;
    world.hub.publishes("anna", [("todo", crate::hub::page("TODO"))]).await;
    world.hub.does("anna", "PUT", "/api/shares/todo/people/dora", json!({ "access": "view" })).await;
    let World { hub, anna } = world;
    let notes = anna.leaves(&hub).await;
    let overview = async || hub.does("anna", "GET", "/api/notes/shown", NOTHING).await;
    let page = |id: &str, title: &str, facts: u8| json!({ "id": id, "set": null, "title": title, "kind": "plan", "facts": facts });
    let (trip, hotel) = (|facts| page("p-lindau01", "Christmas in Lindau", facts), page("p-hotel001", "Hotel SEEHOF", 1));
    let known = json!([{ "handle": "dora", "name": "Dora" }]);
    let shown = json!([{ "handle": "ben", "name": "Ben", "pages": [trip(2), hotel] }, { "handle": "carl", "name": "Carl", "pages": [trip(1)] }]);
    assert_eq!(overview().await, json!({ "shown": shown, "known": known }));

    let unshow = async |person: &str, entry: Value| hub.does("anna", "POST", "/api/notes/unshow", json!({ "person": person, "entry": entry })).await;
    unshow("ben", json!(TRAIN)).await;
    assert_eq!(overview().await["shown"][0]["pages"], json!([trip(1), hotel]));
    unshow("ben", json!("p-lindau01")).await;
    assert_eq!(overview().await["shown"][0]["pages"], json!([hotel]));
    assert_eq!(unshow("ben", NOTHING).await, unshow("nobody", NOTHING).await);
    assert_eq!(overview().await["shown"].as_array().unwrap().len(), 1);
    assert_eq!(hub.refuses("anna", "POST", "/api/notes/unshow", json!({ "person": "ben" })).await, "400 invalid_body");
    // To show something needs its words.
    let show = json!({ "set": null, "path": TRIP, "sha": "a".repeat(64), "person": "ben", "facts": [TRAIN] });
    assert_eq!(hub.refuses("anna", "POST", "/api/notes/show", show).await, "409 workspace_offline");

    // What is lost while it sleeps goes when it is back.
    notes.lock().unwrap().files.remove(TRIP);
    assert_eq!(overview().await["shown"][0]["pages"], json!([trip(1)]));
    let _anna = Workspace::opens(&hub, "anna", notes).await;
    assert_eq!(overview().await["shown"], json!([]));
}

#[tokio::test]
async fn a_page_can_be_linked_with_one_that_somebody_shows() {
    let world = World::new().await;
    let theirs = files().lock().unwrap().files[TRIP].replace("The train leaves at nine.", "Ben drives.");
    let _ben = Workspace::opens(&world.hub, "ben", Folder::of(&[("xmas.md", theirs)])).await;
    let sha = world.hub.does("ben", "POST", "/api/notes/page", json!({ "set": null, "path": "xmas.md" })).await["page"]["sha"].clone();
    world.hub.does("ben", "POST", "/api/notes/show", json!({ "set": null, "path": "xmas.md", "sha": sha, "person": "anna", "facts": [TRAIN] })).await;
    let link = |to: &str| json!({ "set": null, "change": { "do": "link", "path": TRIP, "text": "Ben has a page about this too.", "to": to, "why": "the same" } });
    let tries = async |to: &str| world.hub.asks("anna", "POST", "/api/notes/change", link(to)).await;
    // Not before she said that she wants to look, and every other page is answered like that.
    let no = tries("@ben/p-lindau01").await;
    assert_eq!((no.0, &no.1["error"]["code"]), (404, &json!("notes_gone")));
    world.hub.does("anna", "PUT", "/api/shown-notes/ben", json!({ "answer": "look" })).await;
    for to in ["@ben/p-other001", "@ben/f-gift0001", "@nobody/p-lindau01", "@carl/p-lindau01"] {
        assert_eq!(tries(to).await, no, "{to}");
    }
    let (status, linked) = tries("@ben/p-lindau01").await;
    assert_eq!((status, &linked["page"]["parts"].as_array().unwrap().last().unwrap()["fact"]["links"][0]["to"]), (200, &json!("@ben/p-lindau01")));
    // Two who show each other the same page each see the other's, and one ends theirs alone.
    world.show("ben", &[TRAIN]).await;
    world.says("ben", "look").await;
    assert_eq!((world.sees("anna").await, world.sees("ben").await.len()), (vec!["Christmas in Lindau: Ben drives.".to_owned()], 1));
    world.says("ben", "stop").await;
    assert_eq!((world.sees("anna").await.len(), world.sees("ben").await.len()), (1, 0));
}

#[tokio::test]
async fn a_page_says_who_wrote_what() {
    let world = World::new().await;
    world.anna.has(
        "runs.md",
        &note_page("p-runs0001", "Runs", "", &["2026-12-01: Ten kilometres. <!-- f-runs0001 tile:todo abcd1234 -->", "2026-12-02: Shoes are old. <!-- f-shoes001 you -->"]),
    );
    let other = async || {
        let page = world.page("runs.md").await;
        json!([page["page"]["others"], page["page"]["parts"][0]["fact"]["other"], page["runs"]])
    };
    let runs = json!({ "abcd1234": { "conversation": "assistant", "message": "m1", "at": "2026-12-01T08:00:00.000Z", "routine": null } });
    assert_eq!(other().await, json!([0, false, runs]));
    // What a tile says that others may change is not her own word.
    world.hub.publishes("anna", [("todo", crate::hub::page("TODO"))]).await;
    world.hub.gives("todo", "ben", "edit").await;
    assert_eq!(other().await, json!([1, true, runs]));
    world.hub.does("anna", "POST", "/api/notes/list", json!({ "set": null })).await;
    let asked = world.anna.notes.lock().unwrap().asked.clone();
    assert_eq!(asked.iter().rev().find(|asked| asked["type"] == "notes-list").unwrap()["theirs"], json!(["todo"]));
}

#[tokio::test]
async fn whoever_is_shown_something_is_asked_once() {
    let world = World::new().await;
    world.show("ben", &[TRAIN]).await;
    assert_eq!(world.hub.told(), ["anna: shown-notes", "ben: notices", "ben: shown-notes"]);
    world.show("ben", &[HUT]).await;
    // Until there is a yes, it says nothing of what is on the pages.
    let asked = world.shown("ben").await;
    assert_eq!(asked["offers"], json!([{ "owner": { "handle": "anna", "name": "Anna" }, "pages": 2, "at": asked["offers"][0]["at"] }]));
    assert_eq!((&asked["from"], &asked["never"]), (&json!([]), &json!([])));
    assert_eq!(world.shown("carl").await["offers"], json!([]));
    // No is an answer, and Anna may ask again.
    assert_eq!(world.says("ben", "stop").await["offers"], json!([]));
    assert_eq!((world.copies().await, world.hub.does("anna", "GET", "/api/notes/shown", NOTHING).await["shown"].clone()), (0, json!([])));
    world.show("ben", &[TRAIN]).await;
    assert_eq!(world.shown("ben").await["offers"][0]["pages"], 1);
    world.says("ben", "look").await;
    // What comes later needs no answer.
    world.show("ben", &[HUT]).await;
    assert_eq!((world.shown("ben").await["offers"].clone(), world.sees("ben").await.len()), (json!([]), 2));
    // A question about nothing is taken back.
    world.show("carl", &[TRAIN]).await;
    world.unshow("carl", None).await;
    assert_eq!(world.shown("carl").await["offers"], json!([]));
    assert_eq!(world.hub.count("SELECT COUNT(*) FROM entry_share_people WHERE person_id = 'carl'").await, 0);
}

#[tokio::test]
async fn somebody_can_refuse_all_that_one_person_shows() {
    let world = World::new().await;
    world.show("ben", &[TRAIN]).await;
    let anna = json!([{ "handle": "anna", "name": "Anna" }]);
    assert_eq!(world.says("ben", "never").await, json!({ "offers": [], "from": [], "never": anna }));
    assert_eq!((world.refuses("ben", TRIP, &[TRAIN]).await, world.copies().await), ("409 not_wanted".to_owned(), 0));
    for answer in ["look", "stop", "never"] {
        assert_eq!(world.says("ben", answer).await["never"], anna, "{answer}");
    }
    assert_eq!(world.says("ben", "again").await["never"], json!([]));
    world.show("ben", &[TRAIN]).await;
    world.says("ben", "look").await;
    assert_eq!(world.says("ben", "never").await["from"], json!([]));

    // Whoever never asked is answered nothing, whether there is somebody or not.
    let nothing = json!({ "offers": [], "from": [], "never": [] });
    for owner in ["anna", "ben", "nobody", "NOBODY!", "*"] {
        for answer in ["look", "stop", "never", "again"] {
            assert_eq!(world.hub.does("carl", "PUT", &format!("/api/shown-notes/{owner}"), json!({ "answer": answer })).await, nothing, "{owner} {answer}");
        }
    }
    assert_eq!(world.hub.count("SELECT COUNT(*) FROM entry_share_people WHERE person_id = 'carl'").await, 0);
    assert_eq!(world.hub.refuses("carl", "PUT", "/api/shown-notes/anna", json!({ "answer": "edit" })).await, "400 invalid_body");
}

#[tokio::test]
async fn whoever_is_suspended_shows_nothing_and_is_shown_nothing() {
    let world = World::with_ben().await;
    world.hub.suspends("anna", true).await;
    assert!(world.sees("ben").await.is_empty());
    world.hub.suspends("anna", false).await;
    assert_eq!(world.sees("ben").await, TRAIN_AND_SLEDGE);
}

#[tokio::test]
async fn the_assistant_reads_it_in_the_chat_of_the_board_alone() {
    let world = World::with_ben().await;
    let path = "/api/workspace/shown-notes";
    let read = world.hub.does("br_ben_board", "GET", path, NOTHING).await;
    assert_eq!(read, json!({ "from": world.shown("ben").await["from"] }));
    for (who, why) in
        [("br_ben_tile", "403 board_chat_only"), ("bw_ben", "403 board_chat_only"), ("br_ben_routine", "403 token_not_allowed"), ("br_ben_builder", "403 token_not_allowed")]
    {
        assert_eq!(world.hub.refuses(who, "GET", path, NOTHING).await, why, "{who}");
    }
}

#[tokio::test]
async fn one_person_is_shown_so_much_and_so_many_are_shown_something() {
    let world = World::new().await;
    let many = |page: usize, count: std::ops::Range<usize>| count.map(|n| format!("f-n{page}x{n:04}")).collect::<Vec<_>>();
    for page in [1, 2] {
        let facts: Vec<_> = many(page, 0..150).iter().map(|id| format!("Note {id}. <!-- {id} you -->")).collect();
        world.anna.has(&format!("n{page}.md"), &note_page(&format!("p-many000{page}"), "Many", "", &facts.iter().map(String::as_str).collect::<Vec<_>>()));
    }
    let shows = async |who: &str, page: usize, facts: std::ops::Range<usize>| {
        let facts = many(page, facts);
        world.refuses(who, &format!("n{page}.md"), &facts.iter().map(String::as_str).collect::<Vec<_>>()).await
    };
    assert_eq!(shows("ben", 1, 0..150).await, "200 done");
    assert_eq!(shows("ben", 2, 0..51).await, "409 too_many_shown");
    assert_eq!(shows("ben", 2, 0..50).await, "200 done");
    // Those of the page are counted once, and not beside what was shown of it before.
    assert_eq!(shows("ben", 2, 100..150).await, "200 done");
    assert_eq!(shows("carl", 2, 0..150).await, "200 done");

    let long = format!("{} <!-- f-long0001 you -->", "x".repeat(1001));
    world.anna.has("long.md", &note_page("p-long0001", "Long", "", &[&long, "Short. <!-- f-short001 you -->"]));
    assert_eq!(world.refuses("ben", "long.md", &["f-long0001"]).await, "409 note_too_long");

    world.unshow("ben", None).await;
    world.unshow("carl", None).await;
    for n in 0..=30 {
        world.hub.has_person(&format!("friend{n}"), "A friend").await;
    }
    for n in 0..30 {
        world.show(&format!("friend{n}"), &[TRAIN]).await;
    }
    assert_eq!(world.refuses("friend30", TRIP, &[TRAIN]).await, "409 too_many_readers");
    world.show("friend0", &[TRAIN, SLEDGE]).await;
    world.unshow("friend1", None).await;
    world.show("friend30", &[TRAIN]).await;
}

#[tokio::test]
async fn whom_nobody_has_is_counted_as_everywhere() {
    let world = World::new().await;
    world.show("ben", &[TRAIN]).await;
    for n in 0..30 {
        assert_eq!(world.refuses(&format!("nobody{n}"), TRIP, &[TRAIN]).await, "404 unknown_user");
    }
    // Carl is there, and is refused like somebody who is not. Ben sees something of hers already.
    assert_eq!(world.refuses("carl", TRIP, &[TRAIN]).await, "429 too_many_handles");
    assert_eq!(world.refuses("ben", TRIP, &[SLEDGE]).await, "200 done");
    // And the page asks only so often within a minute.
    let asks = async || world.hub.refuses("anna", "POST", "/api/notes/page", json!({ "set": null, "path": TRIP })).await;
    for _ in 0..240 {
        asks().await;
    }
    assert_eq!(asks().await, "429 too_many_requests");
    world.hub.later(Duration::from_secs(61));
    assert_eq!(asks().await, "200 done");
}

#[tokio::test]
async fn only_what_is_shown_is_kept_and_only_as_long() {
    let world = World::new().await;
    world.show("ben", &[TRAIN, "f-gift0001"]).await;
    world.says("ben", "look").await;
    let holds = async |words: &[&str]| {
        let mut folders = vec![world.hub.data().to_owned()];
        let mut found = Vec::new();
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                if path.extension().is_some_and(|name| name == "sqlite") {
                    // What was written is in the file then, and not in what SQLite writes beside it.
                    rusqlite::Connection::open(&path).unwrap().query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
                }
                if words.iter().any(|word| fs::read(&path).unwrap().windows(word.len()).any(|bytes| bytes == word.as_bytes())) {
                    found.push(path.strip_prefix(world.hub.data()).unwrap().display().to_string());
                }
            }
        }
        found
    };
    let of_hers = holds(&["at nine"]).await;
    assert!(!of_hers.is_empty() && of_hers.iter().all(|file| file.starts_with("users/anna/")), "{of_hers:?}");
    assert_eq!(holds(&["FLU", "SEEHOF", "red sledge"]).await, [""; 0]);
    world.unshow("ben", Some("f-gift0001")).await;
    assert_eq!(holds(&["CELLAR"]).await, [""; 0]);
    world.unshow("ben", None).await;
    assert_eq!(holds(&["at nine", "Lindau"]).await, [""; 0]);
}

#[tokio::test]
async fn a_right_without_its_copy_shows_nothing_and_a_copy_without_a_right_goes() {
    let world = World::with_ben().await;
    let copies = async || world.hub.kit.look("anna", |own| Ok(own.shown()?)).await.unwrap();
    let keeps = async |mut copies: Vec<tilee_storage::tiles::NoteCopy>, change: fn(&mut Vec<tilee_storage::tiles::NoteCopy>)| {
        change(&mut copies);
        let wanted: Vec<_> = copies.iter().map(|copy| format!("{} {}", copy.entry, copy.sha)).collect();
        world.hub.kit.change("anna", move |own| Ok(own.set_shown(&copies, &wanted)?)).await.unwrap();
    };
    let all = copies().await;
    keeps(copies().await, |copies| copies.retain(|copy| copy.entry != TRAIN)).await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge."]);
    // Other words than those that the right was given to, and a copy that nobody sees.
    keeps(all, |copies| {
        for copy in copies.iter_mut().filter(|copy| copy.entry == TRAIN) {
            copy.words = copy.words.replace("nine", "TEN");
        }
        let mut orphan = serde_json::to_value(&copies[1]).unwrap();
        orphan["entry"] = "f-orphan01".into();
        copies.push(serde_json::from_value(orphan).unwrap());
    })
    .await;
    assert_eq!(world.sees("ben").await, ["Christmas in Lindau: Bring the red sledge."]);
    assert_eq!(copies().await.len(), 4);
    assert!(world.hub.kit.work.round("files").await);
    world.hub.settles().await;
    assert!(copies().await.iter().all(|copy| copy.entry != "f-orphan01"));
}

#[tokio::test]
async fn an_account_that_is_deleted_leaves_no_copy_behind() {
    let world = World::with_ben().await;
    world.show("carl", &[TRAIN]).await;
    world.says("carl", "look").await;
    world.hub.told();
    let deletes = async |who: &str| {
        world.hub.sql(&format!("INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at) VALUES ('{who}', '{who}', 'person', 'byo', 'admin', '2026-12-24T00:00:00.000Z', 'marked', '2026-12-24T00:00:00.000Z')")).await;
        world.hub.kit.tell(&Deleting { account: who.into() });
        world.hub.settles().await;
    };
    deletes("ben").await;
    // The sledge was his alone. Carl still sees what is his.
    assert_eq!((world.copies().await, world.sees("carl").await), (2, vec!["Christmas in Lindau: The train leaves at nine.".to_owned()]));
    assert_eq!(world.hub.told(), ["anna: shown-notes"]);
    deletes("anna").await;
    assert!(world.sees("carl").await.is_empty());
    assert_eq!(world.hub.told(), ["carl: notices", "carl: shown-notes", "page: over"]);
}

#[tokio::test]
async fn two_changes_at_once_are_both_kept() {
    let world = World::new().await;
    world.hub.leaves("anna");
    world.hub.leaves("ben");
    let [trip, hotel] = [world.page(TRIP).await["page"]["sha"].clone(), world.page(HOTEL).await["page"]["sha"].clone()];
    let show = |path: &str, sha: Value, facts: Value| json!({ "set": null, "path": path, "sha": sha, "person": "ben", "facts": facts });
    let asks = |body: Value| world.hub.asks.sent("anna", "POST", "/api/notes/show", body);
    let (one, other) = tokio::join!(asks(show(TRIP, trip, json!([TRAIN]))), asks(show(HOTEL, hotel, json!([HUT]))));
    assert_eq!((one.status().as_u16(), other.status().as_u16()), (200, 200));
    world.hub.settles().await;
    world.says("ben", "look").await;
    assert_eq!((world.sees("ben").await.len(), world.copies().await), (2, 4));
}
