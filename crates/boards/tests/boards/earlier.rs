//! What a tile held before its last changes, and putting that back.

use serde_json::{Value, json};
use tilee_boards::{Base, Data, Standing, TileId, View, Writer};
use tilee_kit::{Caller, Refusal};

use crate::hub::{Hub, TODO, code, hears, items, run, session, tile};

const EARLIER: &str = "/api/widgets/todo/contents";
const UNDO: &str = "/api/widgets/todo/contents/undo";

async fn with_todo() -> Hub {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    hub
}

impl Hub {
    /// Stores something in Anna's `todo` as somebody with whom it is shared.
    async fn puts_in_annas(&self, who: &Caller, data: &Value) {
        self.boards.write(&Writer::of(who), &todo(), Base::Any, Data::of(data.clone()).unwrap()).await.unwrap();
    }

    async fn todo(&self) -> Value {
        self.asks("anna", "GET", TODO, "").await.1["data"].clone()
    }

    async fn earlier(&self) -> Value {
        let (status, history) = self.asks("anna", "GET", EARLIER, "").await;
        assert_eq!(status, 200, "{history}");
        history
    }

    async fn restores(&self, id: &Value, body: &Value) -> (u16, Value) {
        self.asks("anna", "POST", &format!("{EARLIER}/{id}/restore"), body.to_string()).await
    }

    async fn undoes(&self, run: &str) -> (u16, Value) {
        self.asks("anna", "POST", UNDO, json!({ "run": run }).to_string()).await
    }

    /// "Undo that", said in a chat.
    async fn undoes_last(&self, token: &str, run: &str, tile: &str) -> (u16, Value) {
        self.asks(token, "POST", &format!("/api/workspace/runs/{run}/undo"), json!({ "widget": tile }).to_string()).await
    }

    /// `todo` reads another form from now on.
    fn reads_form(&self, form: i64) {
        let manifest = format!(r#"{{ "version": 1, "title": "T", "dataVersion": {form} }}"#);
        for view in [View::Draft, View::Published] {
            self.has("anna", view, &[("widgets/todo/index.html", "<p>"), ("widgets/todo/widget.json", &manifest)]);
        }
    }
}

fn todo() -> TileId {
    tile("anna", "todo")
}

#[tokio::test]
async fn is_known_to_the_owner_alone() {
    let hub = with_todo().await;
    hub.has_tiles("ben", &["todo"]);
    hub.puts("anna", &items(&["marmalade"])).await;
    hub.puts_in_annas(&session("ben"), &items(&["bread"])).await;
    let id = &hub.earlier().await["earlier"][0]["id"];
    let restore = format!("{EARLIER}/{id}/restore");
    let base = json!({ "base": "2026-01-01T00:00:00.000Z" }).to_string();
    for (method, path, body) in [("GET", EARLIER, ""), ("DELETE", EARLIER, ""), ("POST", UNDO, r#"{ "run": "r1" }"#), ("POST", &restore, &base)] {
        assert_eq!(hub.asks("", method, path, body.to_owned()).await.0, 401, "{path}");
        for token in ["bw_1", "br_chat", "bc_1", "ba_1"] {
            assert_eq!(hub.asks(token, method, path, body.to_owned()).await.0, 403, "{token} {method} {path}");
        }
    }
    // Ben's tile of that name is his own, and he has no way to ask for hers.
    assert_eq!(hub.asks("ben", "GET", EARLIER, "").await.1, json!({ "widget": "todo", "updatedAt": null, "dataVersion": 1, "present": null, "earlier": [] }));
    assert_eq!(code(&hub.asks("ben", "POST", &restore, base).await), (404, "not_kept"));
    assert_eq!(hub.todo().await, items(&["bread"]));
}

#[tokio::test]
async fn says_what_changed_and_by_whom() {
    let hub = with_todo().await;
    let first = hub.puts("anna", &json!({ "note": "secret", "items": [{ "id": "a", "text": "Milk" }] })).await;
    let second = hub.puts("br_chat", &json!({ "note": "gone", "items": [{ "id": "b", "text": "Eggs" }] })).await;
    let anna = json!({ "kind": "person", "own": true, "by": { "id": "anna", "name": "Anna" } });
    let assistant = json!({ "kind": "assistant", "own": true, "by": null });
    let history = hub.earlier().await;
    let id = &history["earlier"][0]["id"];
    let changes = json!({ "lists": [{ "list": "items", "added": { "count": 1, "names": ["Eggs"] }, "removed": { "count": 1, "names": ["Milk"] } }], "other": true });
    let change = json!({ "at": second, "until": second, "writer": assistant, "putBack": null, "changes": changes });
    let earlier = json!([{ "id": id, "storedAt": first, "writer": anna, "dataVersion": 1, "otherVersion": false, "change": change }]);
    // Of what was there only the names of what changed.
    assert_eq!(history, json!({ "widget": "todo", "updatedAt": second, "dataVersion": 1, "present": { "writer": assistant, "replaced": id }, "earlier": earlier }));

    // Who writes is what they signed in as.
    hub.puts("bw_1", &json!(3)).await;
    hub.puts("br_builder", &json!(4)).await;
    hub.puts_in_annas(&run("br_bens"), &json!(5)).await;
    hub.puts_in_annas(&session("ben"), &json!(6)).await;
    hub.puts("br_routine", &json!(7)).await;
    hub.boards.write(&Writer::push(|_| Ok(())), &todo(), Base::Any, Data::of(json!(8)).unwrap()).await.unwrap();
    hub.puts("ba_1", &json!(9)).await;
    let ben = json!({ "id": "ben", "name": "Ben" });
    let writers: Vec<_> = hub.earlier().await["earlier"].as_array().unwrap().iter().rev().map(|earlier| earlier["change"]["writer"].clone()).collect();
    let expected = [
        ("assistant", true, &Value::Null),
        ("script", true, &Value::Null),
        ("builder", true, &Value::Null),
        ("assistant", false, &ben),
        ("person", false, &ben),
        ("routine", true, &Value::Null),
        ("push", true, &Value::Null),
        ("app", true, &Value::Null),
    ];
    assert_eq!(writers, expected.map(|(kind, own, by)| json!({ "kind": kind, "own": own, "by": by })));
}

#[tokio::test]
async fn is_put_back_as_a_write_of_the_person() {
    let hub = with_todo().await;
    let (full, short) = (items(&["Milk", "Flour"]), items(&["Milk"]));
    let first = hub.puts("bw_1", &full).await;
    let second = hub.puts("anna", &short).await;
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    hub.news();
    let id = &hub.earlier().await["earlier"][0]["id"];
    let (status, back) = hub.restores(id, &json!({ "base": second })).await;
    assert_eq!((status, &back["by"]), (200, &json!({ "id": "anna", "name": "Anna" })));
    assert_eq!(hub.news(), [format!("anna/todo by Person: {full}")]);
    assert!(hears(&mut page, "event: data").await.contains("Flour"));
    // It is one more change, which says what it is and can be undone too.
    let newest = &hub.earlier().await["earlier"][0];
    assert_eq!((&newest["change"]["putBack"], &newest["change"]["changes"]["lists"][0]["added"]["names"]), (&json!(first), &json!(["Flour"])));
    assert_eq!(hub.restores(&newest["id"], &json!({ "base": back["updatedAt"] })).await.0, 200);
    assert_eq!(hub.todo().await, short);
}

#[tokio::test]
async fn is_put_back_only_over_what_the_person_looks_at_and_while_it_is_kept() {
    let hub = with_todo().await;
    hub.puts("bw_1", &json!(1)).await;
    let old = hub.puts("anna", &json!(2)).await;
    let now = hub.puts("bw_1", &json!(3)).await;
    let id = &hub.earlier().await["earlier"][1]["id"];
    let late = hub.restores(id, &json!({ "base": old })).await;
    assert_eq!((code(&late), &late.1["data"], &late.1["updatedAt"]), ((409, "changed"), &json!(3), &json!(now)));
    // Somebody who sees nothing in the tile does not see what is there.
    assert_eq!(code(&hub.restores(id, &json!({ "base": "" })).await), (409, "changed"));
    for body in [json!({}), json!({ "base": now, "other": 1 })] {
        assert_eq!(code(&hub.restores(id, &body).await), (400, "invalid_body"), "{body}");
    }
    let base = json!({ "base": now });
    for none in ["0", "-1", "1e3", "x", "99999999999999999999"] {
        for base in [&base, &json!({ "base": "" })] {
            assert_eq!(code(&hub.asks("anna", "POST", &format!("{EARLIER}/{none}/restore"), base.to_string()).await), (404, "not_kept"), "{none}");
        }
    }
    assert_eq!(code(&hub.asks("anna", "GET", "/api/widgets/ghost/contents", "").await), (404, "unknown_widget"));
    assert_eq!(code(&hub.asks("anna", "GET", "/api/widgets/No!/contents", "").await), (400, "invalid_widget_name"));

    assert_eq!(hub.asks("anna", "DELETE", EARLIER, "").await, (200, json!({ "deleted": 2 })));
    assert_eq!(hub.earlier().await["earlier"], json!([]));
    assert_eq!(code(&hub.restores(id, &base).await), (404, "not_kept"));
    assert_eq!(hub.todo().await, 3);
}

#[tokio::test]
async fn is_not_put_back_over_the_storage_of_the_account() {
    let hub = with_todo().await;
    hub.has_tiles("anna", &["todo", "notes"]);
    let large = json!("x".repeat(700_000));
    hub.puts("bw_1", &large).await;
    let base = hub.puts("anna", &json!(2)).await;
    assert_eq!(hub.asks("anna", "PUT", "/api/data/notes", large.to_string()).await.0, 200);
    let id = &hub.earlier().await["earlier"][0]["id"];
    assert_eq!(code(&hub.restores(id, &json!({ "base": base })).await), (413, "storage_full"));
    assert_eq!(hub.todo().await, 2);
}

#[tokio::test]
async fn of_another_form_is_put_back_only_with_a_second_yes() {
    let hub = with_todo().await;
    hub.puts("bw_1", &json!("form 1")).await;
    let hub = hub.again();
    hub.reads_form(2);
    // The page brought it into the new form.
    let base = hub.puts("anna", &json!("form 2")).await;
    let forms = |history: &Value| {
        let earlier = history["earlier"].as_array().unwrap().iter();
        earlier.map(|earlier| json!([earlier["dataVersion"], earlier["otherVersion"]])).collect::<Vec<_>>()
    };
    let history = hub.earlier().await;
    assert_eq!((&history["dataVersion"], forms(&history)), (&json!(2), vec![json!([1, true])]));
    let id = &history["earlier"][0]["id"];
    assert_eq!(code(&hub.restores(id, &json!({ "base": base })).await), (409, "other_version"));
    assert_eq!(hub.todo().await, "form 2");
    assert_eq!(hub.restores(id, &json!({ "base": base, "otherVersion": true })).await.0, 200);
    // What was put back keeps the form that it has.
    hub.puts("bw_1", &json!(3)).await;
    assert_eq!(forms(&hub.earlier().await), [json!([1, true]), json!([2, false]), json!([1, true])]);
}

#[tokio::test]
async fn is_there_on_a_hub_without_accounts() {
    let (hub, _folder) = Hub::of_folder(&[("widgets/todo/index.html", "<p>"), ("widgets/todo/widget.json", r#"{ "version": 1, "title": "T" }"#)]);
    for data in ["1", "2"] {
        assert_eq!(hub.asks("", "PUT", TODO, data).await.0, 200);
    }
    let history = hub.asks("", "GET", EARLIER, "").await.1;
    let earlier = &history["earlier"][0];
    assert_eq!(earlier["writer"], json!({ "kind": "unknown", "own": true, "by": null }));
    let restore = format!("{EARLIER}/{}/restore", earlier["id"]);
    assert_eq!(hub.asks("", "POST", &restore, json!({ "base": history["updatedAt"] }).to_string()).await.0, 200);
    assert_eq!(hub.asks("", "GET", TODO, "").await.1["data"], 1);
}

#[tokio::test]
async fn a_run_is_undone_once() {
    let hub = with_todo().await;
    hub.puts("anna", &json!(0)).await;
    hub.puts("br_chat", &json!(1)).await;
    hub.puts("br_chat", &json!(2)).await;
    // A page that saves the same once more changes nothing.
    hub.puts("anna", &json!(2)).await;
    assert_eq!(hub.undoes("r1").await.0, 200);
    assert_eq!(hub.todo().await, 0);
    assert_eq!(code(&hub.undoes("r1").await), (409, "changed"));
    assert_eq!(hub.todo().await, 0);
}

#[tokio::test]
async fn a_run_is_not_undone_when_somebody_changed_the_tile_since() {
    let hub = with_todo().await;
    // Nothing is kept of a run that filled an empty tile, nor of one that is none.
    hub.puts("br_later", &json!(0)).await;
    for run in ["r3", "r99"] {
        assert_eq!(code(&hub.undoes(run).await), (404, "not_kept"), "{run}");
    }
    hub.puts("br_chat", &json!(1)).await;
    hub.puts("anna", &json!(2)).await;
    assert_eq!(code(&hub.undoes("r1").await), (409, "changed"));
    hub.puts("br_chat", &json!(3)).await;
    assert_eq!(code(&hub.undoes("r1").await), (409, "changed"));
    assert_eq!(hub.todo().await, 3);
}

#[tokio::test]
async fn somebody_else_undoes_what_their_own_assistant_did() {
    let hub = with_todo().await;
    let undo = async |run: &str| hub.boards.undo(&Writer::of(&session("ben")), &todo(), run, false).await.map(|written| written.person.clone());
    let refused = async |run: &str| undo(run).await.map_err(|refusal: Refusal| refusal.code().to_owned()).unwrap_err();
    hub.puts("anna", &json!(0)).await;
    hub.puts("br_chat", &json!(1)).await;
    assert_eq!(refused("r1").await, "not_kept");
    hub.puts_in_annas(&run("br_bens"), &json!(2)).await;
    hub.shares(Some("view")).await;
    assert_eq!(refused("r5").await, "read_only");
    hub.shares(None).await;
    assert_eq!(refused("r5").await, "not_found");
    assert_eq!(hub.todo().await, 2);
    hub.shares(Some("edit")).await;
    assert_eq!(undo("r5").await.unwrap().as_deref(), Some("ben"));
    assert_eq!(hub.todo().await, 1);
}

#[tokio::test]
async fn the_owner_undoes_what_the_assistant_of_an_editor_did() {
    let hub = with_todo().await;
    hub.puts("anna", &json!(0)).await;
    hub.puts_in_annas(&run("br_bens"), &json!(1)).await;
    // Also when they may not change it any longer.
    hub.shares(None).await;
    assert_eq!(hub.undoes("r5").await.0, 200);
    assert_eq!(hub.todo().await, 0);
}

#[tokio::test]
async fn an_answer_can_say_how_its_change_stands() {
    let hub = with_todo().await;
    let stand = async |account: &str, name: &str, runs: &[&str]| {
        let runs = runs.iter().map(|run| (*run).to_owned()).collect();
        hub.boards.standing(&account.into(), &name.try_into().unwrap(), runs).await.unwrap()
    };
    let stands = async |account: &str, name: &str, run: &str| stand(account, name, &[run]).await[0];
    hub.puts("anna", &json!(0)).await;
    hub.puts("br_chat", &json!(1)).await;
    assert_eq!(stands("anna", "todo", "r1").await, Standing::Stands);
    hub.undoes("r1").await;
    assert_eq!(stands("anna", "todo", "r1").await, Standing::Back);
    hub.puts("anna", &json!(2)).await;
    assert_eq!(stands("anna", "todo", "r1").await, Standing::Stands);
    hub.puts_in_annas(&run("br_bens"), &json!(3)).await;
    assert_eq!(stand("ben", "@anna/todo", &["r5", "r1"]).await, [Standing::Stands, Standing::Gone]);
    hub.shares(Some("view")).await;
    assert_eq!(stand("ben", "@anna/todo", &["r5", "r1"]).await, [Standing::Gone, Standing::Gone]);
    hub.shares(Some("edit")).await;
    assert_eq!(stands("ben", "@anna/todo", "r5").await, Standing::Stands);
    hub.asks("anna", "DELETE", EARLIER, "").await;
    assert_eq!(stands("anna", "todo", "r1").await, Standing::Gone);
    assert_eq!(stands("ben", "@anna/todo", "r5").await, Standing::Gone);
}

#[tokio::test]
async fn an_assistant_undoes_what_it_did_last() {
    let hub = with_todo().await;
    hub.puts("anna", &json!(0)).await;
    hub.puts("br_chat", &json!(1)).await;
    // In a later run, and what a routine did as well. Said once more, it undoes the undoing.
    let (status, back) = hub.undoes_last("br_later", "r3", "todo").await;
    assert_eq!((status, &back["by"]), (200, &Value::Null));
    assert_eq!(hub.todo().await, 0);
    assert_eq!(hub.undoes_last("br_later", "r3", "todo").await.0, 200);
    assert_eq!(hub.todo().await, 1);
    hub.puts("br_routine", &json!(2)).await;
    assert_eq!(hub.undoes_last("br_chat", "r1", "todo").await.0, 200);
    assert_eq!(hub.todo().await, 1);
}

#[tokio::test]
async fn an_assistant_undoes_nothing_else() {
    let hub = with_todo().await;
    hub.puts("anna", &json!(0)).await;
    hub.puts("br_chat", &json!(1)).await;
    for (token, id, expected) in [
        ("br_routine", "r2", (403, "token_not_allowed")),
        ("br_builder", "r4", (403, "token_not_allowed")),
        ("bw_1", "r1", (403, "run_token_required")),
        ("br_chat", "r3", (404, "unknown_run")),
        ("", "r1", (401, "token_required")),
    ] {
        assert_eq!(code(&hub.undoes_last(token, id, "todo").await), expected, "{token}");
    }
    for who in ["anna", "ba_1", "bc_1"] {
        assert_eq!(hub.undoes_last(who, "r1", "todo").await.0, 403, "{who}");
    }
    assert_eq!(code(&hub.undoes_last("br_chat", "r1", "nothing").await), (404, "unknown_widget"));
    assert_eq!(code(&hub.undoes_last("br_chat", "r1", "../x").await), (400, "invalid_widget_name"));
    assert_eq!(hub.todo().await, 1);

    // Not what a person did, the builder, or the assistant of somebody else.
    for (who, data) in [("anna", 2), ("br_builder", 3)] {
        hub.puts(who, &json!(data)).await;
        assert_eq!(code(&hub.undoes_last("br_chat", "r1", "todo").await), (409, "not_last"), "{who}");
    }
    hub.puts_in_annas(&run("br_bens"), &json!(4)).await;
    assert_eq!(code(&hub.undoes_last("br_chat", "r1", "todo").await), (409, "not_last"));
    hub.puts("br_later", &json!(5)).await;
    let hub = hub.again();
    hub.reads_form(2);
    assert_eq!(code(&hub.undoes_last("br_chat", "r1", "todo").await), (409, "other_version"));
    assert_eq!(hub.todo().await, 5);
}

#[tokio::test]
async fn an_assistant_undoes_in_a_shared_tile_what_it_did_itself() {
    let hub = with_todo().await;
    let undoes = async || hub.undoes_last("br_bens", "r5", "@anna/todo").await;
    hub.puts("anna", &json!(0)).await;
    assert_eq!(code(&undoes().await), (409, "not_last"));
    hub.puts("br_chat", &json!(1)).await;
    assert_eq!(code(&undoes().await), (409, "not_last"));
    hub.puts_in_annas(&run("br_bens"), &json!(2)).await;
    hub.shares(Some("view")).await;
    assert_eq!(code(&undoes().await), (403, "read_only"));
    hub.shares(Some("edit")).await;
    let (status, back) = undoes().await;
    assert_eq!((status, &back["by"]), (200, &json!({ "id": "ben", "name": "Ben" })));
    assert_eq!(hub.todo().await, 1);
    assert_eq!(code(&hub.undoes_last("br_bens", "r5", "@cara/todo").await), (404, "not_found"));
}
