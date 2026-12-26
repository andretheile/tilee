//! What a run did to tiles, under its answer.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, header};
use serde_json::{Value, json};
use tilee_boards::{Base, Data, TileId, Writer};
use tilee_kit::{By, Caller, RunKind};

use crate::hub::{Hub, Page, kept_messages, routine};

fn items(names: &[&str]) -> Value {
    json!({ "items": names.iter().map(|name| json!({ "id": name, "text": name })).collect::<Vec<_>>() })
}

/// A run of Anna's that goes, and the token with which its agent acts.
struct Run {
    id: String,
    token: String,
}

impl Hub {
    /// Anna's board has its tiles, and her workspace is there.
    async fn with_tiles() -> (Self, Page) {
        let hub = Self::new().await;
        hub.has_board(json!([]), &[]).await;
        let runner = hub.runner().await;
        (hub, runner)
    }

    async fn goes(&self, runner: &mut Page, conversation: &str) -> Run {
        let id = self.run(conversation, "Go").await;
        let token = runner.hears().await["runToken"].as_str().unwrap().to_owned();
        Run { id, token }
    }

    async fn stores(&self, run: &Run, tile: &str, data: Value) {
        let request = Request::put(format!("/api/data/{tile}")).header(header::AUTHORIZATION, format!("Bearer {}", run.token));
        let (status, answer) = self.call(request.body(Body::from(data.to_string())).unwrap()).await;
        assert_eq!(status, 200, "{answer}");
    }

    /// Anna stores something herself.
    async fn puts_in(&self, tile: &str, data: Value) {
        assert_eq!(self.asks("PUT", &format!("/api/data/{tile}"), data).await.0, 200);
    }

    async fn proposes(&self, run: &Run, tile: &str, data: Value) -> (u16, Value) {
        self.posts(&run.token, &format!("/api/workspace/runs/{}/propose", run.id), json!({ "widget": tile, "base": null, "from": "plan.jpg", "data": data })).await
    }

    /// The newest message of a conversation.
    async fn newest(&self, conversation: &str) -> Value {
        self.reads(conversation).await["messages"].as_array().unwrap().last().unwrap().clone()
    }
}

#[tokio::test]
async fn an_answer_says_what_its_run_changed_and_whether_that_stands() {
    let (hub, mut runner) = Hub::with_tiles().await;
    hub.puts_in("todo", items(&["Tea"])).await;
    hub.puts_in("notes", json!("")).await;
    let run = hub.goes(&mut runner, "assistant").await;
    hub.stores(&run, "todo", items(&["Tea", "Milk"])).await;
    hub.stores(&run, "todo", items(&["Tea", "Milk", "Eggs", "Rice", "Flour"])).await;
    hub.stores(&run, "notes", json!("Hello")).await;
    hub.ends(&run.id, "").await;

    let answer = hub.newest("assistant").await;
    let added = json!({ "lists": [{ "list": "items", "added": { "count": 4, "names": ["Milk", "Eggs", "Rice"] } }], "other": false });
    assert_eq!(answer["textSaid"]["code"], "chat.contents_only");
    assert_eq!(answer["contents"], json!([{ "tile": "todo", "changes": added }, { "tile": "notes", "changes": { "lists": [], "other": true } }]));

    assert_eq!(hub.asks("POST", "/api/widgets/todo/contents/undo", json!({ "run": run.id })).await.0, 200);
    assert_eq!(hub.asks("DELETE", "/api/widgets/notes/contents", Value::Null).await.0, 200);
    let answer = hub.newest("assistant").await;
    assert_eq!(answer["contents"].as_array().unwrap().iter().map(|one| &one["stands"]).collect::<Vec<_>>(), ["back", "gone"]);
    // That is how it stands now, and is asked again each time.
    let kept = hub.kit.look("anna", |own| Ok(kept_messages(own, "assistant")?.iter().any(|message| message.to_string().contains("stands"))));
    assert!(!kept.await.unwrap());
}

#[tokio::test]
async fn a_change_of_which_nothing_is_kept_is_not_under_the_answer() {
    let (hub, mut runner) = Hub::with_tiles().await;
    hub.puts_in("todo", items(&["Tea"])).await;
    let run = hub.goes(&mut runner, "builder").await;
    // There was nothing before.
    hub.stores(&run, "notes", json!("Hello")).await;
    hub.stores(&run, "todo", items(&["Milk"])).await;
    // It puts that back itself.
    hub.stores(&run, "todo", items(&["Tea"])).await;
    hub.ends(&run.id, "Done.").await;
    assert_eq!(hub.newest("builder").await["contents"], Value::Null);
}

#[tokio::test]
async fn a_tile_of_somebody_else_has_its_name_on_the_board() {
    let (hub, mut runner) = Hub::with_tiles().await;
    let files = json!({
        "board.json": json!({ "version": 1, "title": "Club", "pinned": [] }).to_string(),
        "widgets/plan/widget.json": json!({ "version": 1, "title": "Plan" }).to_string(),
        "widgets/plan/index.html": "<!doctype html><p>",
    });
    let request = Request::put("/api/workspace/snapshot/published").header(header::AUTHORIZATION, "Bearer bw_club");
    let sent = hub.call(request.body(Body::from(json!({ "commit": "abc1234", "files": files }).to_string())).unwrap()).await;
    assert_eq!(sent.0, 200, "{}", sent.1);
    let share = "INSERT INTO person_shares (owner_id, widget, person_id, access, shared_at) VALUES ('club', 'plan', 'anna', 'edit', '2026-01-01T00:00:00.000Z')";
    hub.kit.change_all(move |everyone| Ok(everyone.db().execute(share, [])?)).await.unwrap();

    let plan = TileId { owner: "club".into(), name: "plan".try_into().unwrap() };
    let stores = async |writer: Writer, data: Value| hub.boards.write(&writer, &plan, Base::Any, Data::of(&data).unwrap()).await.unwrap();
    stores(Writer::person("anna"), items(&["Tea"])).await;
    let run = hub.goes(&mut runner, "assistant").await;
    let agent = Caller::new("anna", By::Run(tilee_kit::Run { id: Arc::from(&*run.id), kind: RunKind::Assistant }), |_| Ok(true));
    stores(Writer::of(&agent), items(&["Milk"])).await;
    hub.ends(&run.id, "Done.").await;
    let answer = hub.newest("assistant").await;
    assert_eq!((&answer["contents"][0]["tile"], &answer["contents"][0]["stands"]), (&json!("@club/plan"), &Value::Null));

    // It is no longer theirs to undo.
    hub.kit.change_all(|everyone| Ok(everyone.db().execute("DELETE FROM person_shares", [])?)).await.unwrap();
    assert_eq!(hub.newest("assistant").await["contents"][0]["stands"], "gone");
}

#[tokio::test]
async fn what_a_run_proposes_is_under_its_answer_and_waits_in_the_bell() {
    let (hub, mut runner) = Hub::with_tiles().await;
    let run = hub.goes(&mut runner, "assistant").await;
    let (_, first) = hub.proposes(&run, "todo", items(&["Milk"])).await;
    let (status, made) = hub.proposes(&run, "todo", items(&["Milk", "Eggs"])).await;
    let added = json!({ "lists": [{ "list": "items", "added": { "count": 2, "names": ["Milk", "Eggs"] } }], "other": false });
    assert_eq!((status, &made), (201, &json!({ "id": made["id"], "changes": added, "replaced": 1, "channel": null })));
    assert_ne!(first["id"], made["id"]);
    hub.ends(&run.id, "").await;

    let answer = hub.newest("assistant").await;
    assert_eq!((&answer["textSaid"]["code"], &answer["proposed"]), (&json!("chat.proposed_only"), &json!([{ "id": made["id"], "tile": "todo" }])));
    let waiting = async || {
        let (_, list) = hub.asks("GET", "/api/notices", Value::Null).await;
        list["notices"].as_array().unwrap().iter().map(|notice| ["key", "group", "kind", "tile"].map(|field| notice[field].clone())).collect::<Vec<_>>()
    };
    let id = made["id"].as_i64().unwrap();
    assert_eq!(waiting().await, [[json!(format!("proposed:{id}")), json!("waiting"), json!("proposed-data"), json!({ "widget": "todo", "title": "To do" })]]);
    assert_eq!(hub.asks("POST", &format!("/api/proposed/{id}/close"), json!({ "answer": "no" })).await.0, 200);
    assert_eq!(waiting().await, Vec::<[Value; 4]>::new());
}

#[tokio::test]
async fn an_assistant_alone_proposes_and_only_while_it_goes() {
    let (hub, mut runner) = Hub::with_tiles().await;
    let code = |(status, answer): (u16, Value)| (status, answer["error"]["code"].as_str().unwrap_or("taken").to_owned());
    let is = |status: u16, code: &str| (status, code.to_owned());
    let builder = hub.goes(&mut runner, "builder").await;
    assert_eq!(code(hub.proposes(&builder, "todo", json!(1)).await), is(403, "token_not_allowed"));
    let run = hub.goes(&mut runner, "assistant").await;
    let others = Run { id: builder.id, token: run.token.clone() };
    assert_eq!(code(hub.proposes(&others, "todo", json!(1)).await), is(404, "unknown_run"));
    let workspace = Run { id: run.id.clone(), token: "bw_anna".into() };
    assert_eq!(code(hub.proposes(&workspace, "todo", json!(1)).await), is(403, "run_token_required"));
    assert_eq!(code(hub.proposes(&run, "To do", json!(1)).await), is(400, "invalid_widget_name"));
    let path = format!("/api/workspace/runs/{}/propose", run.id);
    for body in [json!({ "widget": "todo", "from": "a", "data": 1 }), json!({ "widget": "todo", "base": null, "from": "a" })] {
        assert_eq!(code(hub.posts(&run.token, &path, body).await), is(400, "invalid_body"));
    }
    hub.ends(&run.id, "Done.").await;
    assert_eq!(hub.proposes(&run, "todo", json!(1)).await.0, 401);

    hub.starts(routine()).await.unwrap();
    let trigger = runner.hears().await;
    let run = Run { id: trigger["run"].as_str().unwrap().into(), token: trigger["runToken"].as_str().unwrap().into() };
    assert_eq!(code(hub.proposes(&run, "@club/plan", json!(1)).await), is(403, "own_tiles_only"));
    assert_eq!(code(hub.proposes(&run, "todo", json!(1)).await), is(201, "taken"));
}

#[tokio::test]
async fn what_a_tile_read_for_a_run_is_proposed_as_the_runner_says_it() {
    let (hub, mut runner) = Hub::with_tiles().await;
    let read = |tile: &str, file: &str| json!({ "widget": tile, "base": null, "from": "plan.xls", "file": file, "data": items(&["Milk"]), "unsure": { "names": ["FB", "FB"], "count": 1 } });
    let code = |(status, answer): (u16, Value)| (status, answer["error"]["code"].as_str().unwrap_or("taken").to_owned());
    for conversation in ["assistant", "builder"] {
        let run = hub.goes(&mut runner, conversation).await;
        let path = format!("/api/workspace/runs/{}/intake", run.id);
        // Its agent cannot say that a script read something.
        assert_eq!(code(hub.posts(&run.token, &path, read("todo", "/files/plan.xls")).await), (403, "token_not_allowed".into()));
        assert_eq!(code(hub.posts("bw_anna", &path, read("@club/plan", "/files/plan.xls")).await), (400, "invalid_widget_name".into()));
        assert_eq!(code(hub.posts("bw_anna", &path, read("todo", "/workspace/board.json")).await), (400, "invalid_body".into()));
        assert_eq!(code(hub.posts("bw_club", &path, read("todo", "/files/plan.xls")).await), (404, "unknown_run".into()));
        let (status, made) = hub.posts("bw_anna", &path, read("todo", "/files/plan.xls")).await;
        assert_eq!((status, &made["channel"]), (201, &Value::Null), "{made}");
        hub.ends(&run.id, "Look at it.").await;
        assert_eq!(hub.newest(conversation).await["proposed"], json!([{ "id": made["id"], "tile": "todo" }]));
        assert_eq!(code(hub.posts("bw_anna", &path, read("todo", "/files/plan.xls")).await), (404, "unknown_run".into()));
    }
    let (_, waits) = hub.asks("GET", "/api/proposed", Value::Null).await;
    let open = waits["proposed"].as_array().unwrap().iter().filter(|one| one["state"] == "open").map(|one| [&one["reader"], &one["unsure"]]).collect::<Vec<_>>();
    assert_eq!(open, [[&json!(true), &json!({ "names": ["FB"], "count": 1 })]], "{waits}");
}
