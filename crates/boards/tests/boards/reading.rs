//! A file that a tile reads by itself.

use std::future::ready;
use std::time::Duration;

use axum::response::Response;
use serde_json::{Value, json};
use tilee_boards::{Source, View};
use tilee_kit::{Answer, Refusal};
use tilee_rules::triggers::{Id, Upload};

use crate::hub::{Hub, TODO, code, hears, items};

const FILE: &str = "/files/uploads/2026-12-22/plan.xls";
const MANIFEST: &str = r#"{ "version": 1, "title": "Roster", "intake": { "command": "./intake.py", "files": ["xls", "csv"] } }"#;

/// The next that a page or a runner hears of this kind.
async fn next(stream: &mut Response, event: &str) -> Value {
    let heard = hears(stream, &format!("event: {event}\n")).await;
    let (_, heard) = heard.split_once(&format!("event: {event}\ndata: ")).unwrap();
    serde_json::from_str(heard.lines().next().unwrap()).unwrap()
}

fn attached(name: &str) -> Source {
    Source::Attached(Upload { id: Id::made("up_1"), name: name.into(), size: 20, kind: Some("application/vnd.ms-excel".into()) })
}

/// What the script made of the file, for the tile as it was at `base`.
fn made(data: &Value, base: Option<&str>, unsure: &Value) -> Value {
    json!({ "base": base, "file": FILE, "data": data, "unsure": unsure })
}

impl Hub {
    /// Anna's `todo` reads rosters by itself and her `plan` reads nothing. Her page is open, and her runner is there, which
    /// can do this.
    async fn with_reader() -> (Self, Response, Response) {
        let hub = Self::with_people().await;
        let plain = r#"{ "version": 1, "title": "Plan" }"#;
        let files = [("widgets/todo/widget.json", MANIFEST), ("widgets/todo/index.html", "<p>"), ("widgets/plan/widget.json", plain), ("widgets/plan/index.html", "<p>")];
        hub.has("anna", View::Draft, &files);
        let mut runner = hub.connects("intake").await;
        hears(&mut runner, ": connected").await;
        let page = hub.answers("anna", "GET", "/api/events", "").await;
        (hub, page, runner)
    }

    async fn reads(&self, tile: &str, source: Answer<Source>) -> Result<Value, String> {
        let reading = self.boards.read_file(&"anna".into(), tile, ready(source)).await;
        reading.map(|reading| json!(reading)).map_err(|refusal| refusal.code().to_owned())
    }

    /// Has `todo` read a file that Anna attached.
    async fn begins(&self) -> String {
        self.reads("todo", Ok(attached("plan.xls"))).await.unwrap()["id"].as_str().unwrap().to_owned()
    }

    async fn says(&self, id: &str, answer: Value) -> (u16, Value) {
        self.asks("bw_1", "POST", &format!("/api/workspace/intakes/{id}"), answer.to_string()).await
    }

    async fn stands(&self, id: &str) -> Value {
        self.asks("anna", "GET", &format!("/api/intakes/{id}"), "").await.1
    }

    async fn waiting(&self) -> Value {
        self.asks("anna", "GET", "/api/proposed", "").await.1["proposed"].clone()
    }
}

#[tokio::test]
async fn a_tile_reads_a_file_of_a_kind_that_it_knows() {
    let (hub, _, mut runner) = Hub::with_reader().await;
    // Whatever is wrong with the file is said once it is clear that the tile is there.
    let gone = || Err(Refusal::missing("unknown_upload", "gone"));
    for tile in ["nothing", "@ben/todo", "../todo"] {
        assert_eq!(hub.reads(tile, gone()).await, Err("unknown_widget".into()));
    }
    assert_eq!(hub.reads("todo", gone()).await, Err("unknown_upload".into()));
    assert_eq!(hub.reads("plan", Ok(attached("plan.xls"))).await, Err("no_reader".into()));
    assert_eq!(hub.reads("todo", Ok(attached("plan.pdf"))).await, Err("no_reader".into()));
    assert_eq!(hub.reads("todo", Ok(Source::Proposal(12))).await, Err("not_kept".into()));

    let reading = hub.reads("todo", Ok(attached("plan.xls"))).await.unwrap();
    let id = reading["id"].as_str().unwrap();
    assert_eq!(reading, json!({ "id": id, "tile": "todo", "name": "plan.xls", "state": "reading" }));
    let upload = json!({ "id": "up_1", "name": "plan.xls", "size": 20, "type": "application/vnd.ms-excel" });
    assert_eq!(next(&mut runner, "trigger").await, json!({ "type": "intake", "id": id, "widget": "todo", "name": "plan.xls", "upload": upload }));
    assert_eq!(hub.stands(id).await, reading);
    assert_eq!(code(&hub.asks("ben", "GET", &format!("/api/intakes/{id}"), "").await), (404, "unknown_intake"));
}

#[tokio::test]
async fn what_was_read_waits_for_the_person() {
    let (hub, mut page, _runner) = Hub::with_reader().await;
    let id = hub.begins().await;
    let unsure = json!({ "names": ["FB", "K2", "FB", "N\u{202e}1", "X9", ""], "count": 6 });
    assert_eq!(hub.says(&id, made(&items(&["Milk"]), None, &unsure)).await, (200, json!({ "ok": true })));
    let heard = next(&mut page, "intake").await;
    let waiting = hub.waiting().await;
    assert_eq!(heard, json!({ "id": id, "tile": "todo", "name": "plan.xls", "state": "proposed", "proposal": waiting[0]["id"] }));
    // How many there are the runner says; what does not show is gone from the names.
    assert_eq!((&waiting[0]["from"], &waiting[0]["reader"]), (&json!("plan.xls"), &json!(true)));
    assert_eq!(waiting[0]["unsure"], json!({ "names": ["FB", "K2", "N 1"], "count": 6 }));
    assert_eq!(hub.asks("anna", "GET", TODO, "").await.1["data"], Value::Null);
    // An answer comes once.
    assert_eq!(code(&hub.says(&id, made(&items(&["Eggs"]), None, &Value::Null)).await), (404, "unknown_intake"));

    // The tile changed, so the file is read again from where the workspace keeps it.
    let at = hub.puts("anna", &items(&["Eggs"])).await;
    let first = waiting[0]["id"].as_i64().unwrap();
    assert_eq!(hub.reads("plan", Ok(Source::Proposal(first))).await, Err("not_kept".into()));
    let again = hub.reads("todo", Ok(Source::Proposal(first))).await.unwrap();
    assert_eq!(again["name"], "plan.xls");
    hub.says(again["id"].as_str().unwrap(), made(&items(&["Eggs", "Milk"]), Some(&at), &Value::Null)).await;
    let waiting = hub.waiting().await;
    assert_eq!((&waiting[0]["state"], &waiting[1]["state"], waiting[0].get("unsure")), (&json!("open"), &json!("replaced"), None));
    assert_eq!(hub.reads("todo", Ok(Source::Proposal(first))).await, Err("not_kept".into()));
}

#[tokio::test]
async fn a_file_is_read_against_the_tile_as_it_is_now() {
    let (hub, mut page, _runner) = Hub::with_reader().await;
    let id = hub.begins().await;
    let at = hub.puts("anna", &items(&["Milk"])).await;
    assert_eq!(code(&hub.says(&id, made(&items(&["Bread"]), None, &Value::Null)).await), (409, "changed"));
    assert_eq!(hub.stands(&id).await["state"], "reading");
    let same = made(&items(&["Milk"]), Some(&at), &json!({ "names": ["FB"], "count": 1 }));
    assert_eq!(code(&hub.says(&id, same).await), (409, "nothing_changes"));
    let heard = next(&mut page, "intake").await;
    assert_eq!((&heard["state"], &heard["unsure"]), (&json!("same"), &json!({ "names": ["FB"], "count": 1 })));
}

#[tokio::test]
async fn a_reading_can_fail_in_many_ways() {
    let (hub, _, _runner) = Hub::with_reader().await;
    let large = made(&json!("x".repeat(1024 * 1024)), None, &Value::Null);
    for (says, status, state) in [
        (json!({ "refuse": "No roster:\n\u{202e}no days." }), 200, json!({ "state": "refused", "said": "No roster: no days." })),
        (json!({ "refuse": "\n" }), 200, json!({ "state": "failed", "why": "script" })),
        (json!({ "failed": "time" }), 200, json!({ "state": "failed", "why": "time" })),
        (large, 413, json!({ "state": "failed", "why": "size" })),
    ] {
        let id = hub.begins().await;
        assert_eq!(hub.says(&id, says).await.0, status);
        let mut stands = hub.stands(&id).await;
        for name in ["id", "tile", "name"] {
            stands.as_object_mut().unwrap().remove(name);
        }
        assert_eq!(stands, state);
    }
    assert_eq!(hub.waiting().await, json!([]));

    let id = hub.begins().await;
    let right = made(&items(&["Milk"]), None, &Value::Null);
    let with = |name: &str, value: Value| {
        let mut wrong = right.clone();
        wrong[name] = value;
        wrong
    };
    for wrong in [
        json!({}),
        json!([]),
        with("said", json!("x")),
        with("file", json!("/workspace/board.json")),
        with("file", json!("/files/")),
        json!({ "failed": "tired" }),
        json!({ "refuse": 3 }),
    ] {
        let refused = hub.says(&id, wrong).await;
        assert_eq!((code(&refused), refused.1["error"]["message"].as_str().unwrap().starts_with("expected { \"base\"")), ((400, "invalid_body"), true));
    }
    // Only the runner says what the script read: a run's word is an agent's.
    for (who, status) in [("anna", 403), ("br_chat", 403), ("", 401)] {
        assert_eq!(hub.asks(who, "POST", &format!("/api/workspace/intakes/{id}"), right.to_string()).await.0, status, "{who}");
    }
    assert_eq!(hub.stands(&id).await["state"], "reading");
}

#[tokio::test]
async fn three_files_are_read_at_once_and_what_came_of_them_is_known_for_a_while() {
    let (hub, _, _runner) = Hub::with_reader().await;
    let first = hub.begins().await;
    hub.begins().await;
    hub.begins().await;
    assert_eq!(hub.reads("todo", Ok(attached("plan.xls"))).await, Err("intake_busy".into()));
    hub.says(&first, json!({ "failed": "script" })).await;
    let mut last = hub.begins().await;
    assert_eq!(hub.stands(&first).await["state"], "failed");
    for _ in 0..17 {
        hub.says(&last, json!({ "failed": "script" })).await;
        last = hub.begins().await;
    }
    assert_eq!(code(&hub.asks("anna", "GET", &format!("/api/intakes/{first}"), "").await), (404, "unknown_intake"));
    hub.says(&last, json!({ "failed": "script" })).await;
    hub.clock.move_by(10 * 60_000);
    hub.begins().await;
    assert_eq!(hub.stands(&last).await["error"]["code"], "unknown_intake");
}

#[tokio::test]
async fn a_reading_of_which_nothing_comes_back_is_given_up() {
    let (hub, mut page, _runner) = Hub::with_reader().await;
    let id = hub.begins().await;
    hub.kit.work.settled().await;
    let passes = async |minutes: u64| {
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(minutes * 60)).await;
        tokio::time::resume();
    };
    // After its first minute the hub also tidies what boards share on the disk, and says so in the log.
    passes(1).await;
    while hub.log().is_empty() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    passes(5).await;
    let heard = next(&mut page, "intake").await;
    assert_eq!((&heard["id"], &heard["state"], &heard["why"]), (&json!(id), &json!("failed"), &json!("away")));
    assert_eq!(code(&hub.says(&id, made(&items(&["Milk"]), None, &Value::Null)).await), (404, "unknown_intake"));
}

#[tokio::test]
async fn a_workspace_that_cannot_read_one_is_not_asked() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, &[("widgets/todo/widget.json", MANIFEST), ("widgets/todo/index.html", "<p>")]);
    let away = hub.begins().await;
    hub.kit.work.settled().await;
    assert_eq!((&hub.stands(&away).await["state"], &hub.stands(&away).await["why"]), (&json!("failed"), &json!("away")));
    let mut runner = hub.connects("folders").await;
    hears(&mut runner, ": connected").await;
    let old = hub.begins().await;
    hub.kit.work.settled().await;
    assert_eq!(hub.stands(&old).await["why"], "fence");
}
