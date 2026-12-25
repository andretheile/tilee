//! What a tile holds, and who changes it.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use axum::body::Body;
use futures_util::stream;
use serde_json::{Value, json};
use tilee_boards::{Attempt, Base, Data, NotChanged, Proposal, Proposer, View, Writer};
use tilee_kit::{By, Caller, Refusal, RunKind};
use tilee_rules::item_change::{ItemChange, NotMade, Words};

use crate::hub::{Hub, TODO, code, hears, run, session, tile};

#[tokio::test]
async fn is_kept_for_a_tile_with_who_wrote_it() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    assert_eq!(hub.asks("anna", "GET", "/api/data/todo", "").await, (200, json!({ "data": null, "updatedAt": null, "by": null })));

    // As JavaScript writes it: what the page is told, reads and has stored is one text.
    let (status, stored) = hub.asks("anna", "PUT", "/api/data/todo", r#"{ "b": 1.0, "2": "é", "1": [] }"#).await;
    assert_eq!((status, &stored["by"]), (200, &json!({ "id": "anna", "name": "Anna" })));
    let answer = hub.answers("anna", "GET", "/api/data/todo", "").await;
    let text = axum::body::to_bytes(answer.into_body(), 1000).await.unwrap();
    let expected = format!(r#"{{"data":{{"1":[],"2":"é","b":1}},"updatedAt":{},"by":{{"id":"anna","name":"Anna"}}}}"#, stored["updatedAt"]);
    assert_eq!(std::str::from_utf8(&text).unwrap(), expected);

    // A script and an agent of hers are nobody.
    assert_eq!(hub.asks("bw_1", "PUT", "/api/data/todo", "2").await.1["by"], Value::Null);
    assert_eq!(hub.asks("br_chat", "PUT", "/api/data/todo", "3").await.1["by"], Value::Null);
    assert_eq!(hub.news(), [r#"anna/todo by Person: {"1":[],"2":"é","b":1}"#, "anna/todo by Script: 2", "anna/todo by Assistant in r1 of anna: 3"]);
}

#[tokio::test]
async fn is_replaced_only_when_it_is_what_the_change_was_made_from() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    let put = async |base: &str, data: &'static str| hub.asks("anna", "PUT", &format!("/api/data/todo?base={base}"), data).await;
    let first = put("", "1").await.1["updatedAt"].as_str().unwrap().to_owned();
    let second = put(&first, "2").await.1["updatedAt"].as_str().unwrap().to_owned();
    // Written within the same millisecond, they have two versions.
    assert!(second > first);
    for base in ["", "null", &first] {
        let answer = put(base, "3").await;
        assert_eq!(code(&answer), (409, "changed"), "{base}");
        let Value::Object(mut body) = answer.1 else { panic!() };
        body.remove("error");
        assert_eq!(Value::from(body), json!({ "data": 2, "updatedAt": second, "by": { "id": "anna", "name": "Anna" } }));
    }
    assert_eq!(code(&put("yesterday", "3").await), (400, "invalid_base"));
}

#[tokio::test]
async fn may_be_nested_deeper_than_anybody_looks() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    let deep = |inner: &str| format!("{}{inner}{}", "[".repeat(2000), "]".repeat(2000));
    let mut page = hub.answers("anna", "GET", "/api/events", "").await;
    let first = hub.asks("anna", "PUT", TODO, deep(" 1 ")).await.1["updatedAt"].clone();
    assert!(hears(&mut page, "event: data").await.contains(&deep("1")));
    let holds = async |inner: &str| hub.asks("anna", "GET", TODO, "").await.1.as_str().unwrap().contains(&format!("\"data\":{},", deep(inner)));
    assert!(holds("1").await);
    let (status, answer) = hub.asks("anna", "PUT", &format!("{TODO}?base="), "2").await;
    assert!(status == 409 && answer.as_str().unwrap().contains(&deep("1")), "somebody else's change is shown beside the refusal");

    // What changed is not known, and that is no reason to say that nothing did.
    let anna = Writer::of(&session("anna"));
    let new =
        Proposal { tile: "todo".try_into().unwrap(), base: Some(first.as_str().unwrap().parse().unwrap()), from: "a".into(), data: Data::parse(&deep("2")).unwrap(), read: None };
    let by = Proposer { run: "r1".into(), routine: None, conversation: "assistant".into() };
    let made = hub.boards.propose(&run("br_chat"), by, new).await.unwrap();
    assert!(made.changes.is_none());
    let (status, seen) = hub.asks("anna", "GET", &format!("/api/proposed/{}", made.id), "").await;
    assert!(status == 200 && seen.as_str().unwrap().contains(&deep("2")));
    assert_eq!(hub.asks("anna", "POST", &format!("/api/proposed/{}/take", made.id), "").await.0, 200);
    assert!(holds("2").await);

    let earlier = hub.asks("anna", "GET", "/api/widgets/todo/contents", "").await.1;
    assert_eq!(earlier["earlier"][0]["change"]["changes"], Value::Null);
    let restore = format!("/api/widgets/todo/contents/{}/restore", earlier["earlier"][0]["id"]);
    assert_eq!(hub.asks("anna", "POST", &restore, json!({ "base": earlier["updatedAt"] }).to_string()).await.0, 200);
    assert!(holds("1").await);
    // There is no thing in it that somebody could change.
    let change = hub.boards.change_in(&anna, &tile("anna", "todo"), |_| Ok(())).await;
    assert!(matches!(change, Err(NotChanged::Item(NotMade::Gone))));
}

#[tokio::test]
async fn is_json_of_at_most_a_megabyte_for_a_tile_that_is_there() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, &[("widgets/knows/widget.json", r#"{ "version": 1, "title": "K", "kind": "memory" }"#), ("widgets/broken/index.html", "")]);
    hub.has("anna", View::Published, &[("widgets/old/index.html", "")]);
    let text = |length| format!("\"{}\"", "x".repeat(length - 2));
    let most = Data::MOST;
    for (path, body, expected) in [
        ("/api/data/Todo", "1".to_owned(), (400, "invalid_widget_name")),
        ("/api/data/todo", "1".to_owned(), (404, "unknown_widget")),
        ("/api/data/knows", "1".to_owned(), (409, "no_contents")),
        ("/api/data/old", "{".to_owned(), (400, "invalid_json")),
        ("/api/data/old", text(most + 1), (413, "payload_too_large")),
        // Of a tile that cannot be shown, or is published still, it is kept.
        ("/api/data/broken", "1".to_owned(), (200, "")),
        ("/api/data/old", "1".to_owned(), (200, "")),
    ] {
        assert_eq!(code(&hub.asks("anna", "PUT", path, body).await), expected, "{path}");
    }
    // The person has room for 1 MB in all: what is there is said, and stays.
    let answer = hub.asks("anna", "PUT", "/api/data/old", text(most)).await;
    assert_eq!(code(&answer), (413, "storage_full"));
    assert!(answer.1["error"]["message"].as_str().unwrap().starts_with("your widgets' data has reached the 1 MB"));
    assert_eq!(hub.asks("anna", "GET", "/api/data/old", "").await.1["data"], 1);
    // Whatever was kept under the name, a tile of what the assistant knows has nothing. An app does not learn of it.
    assert_eq!(hub.asks("anna", "GET", "/api/data/knows", "").await, (200, json!({ "data": null, "updatedAt": null, "by": null })));
    assert_eq!(code(&hub.asks("ba_1", "GET", "/api/data/knows", "").await), (404, "unknown_widget"));
}

#[tokio::test]
async fn is_written_by_programs_so_often_a_minute() {
    let hub = Hub::with_people().await;
    // However long a machine takes for so many writes.
    hub.clock.set(Some(hub.clock.now()));
    hub.has_tiles("anna", &["todo"]);
    for _ in 0..60 {
        assert_eq!(hub.asks("bw_1", "PUT", "/api/data/todo", "1").await.0, 200);
        assert_eq!(hub.asks("br_chat", "PUT", "/api/data/todo", "1").await.0, 200);
    }
    let refused = hub.answers("ba_1", "PUT", "/api/data/todo", "1").await;
    assert_eq!((refused.status().as_u16(), refused.headers()["retry-after"].to_str().unwrap()), (429, "60"));
    assert_eq!(hub.asks("anna", "PUT", "/api/data/todo", "1").await.0, 200);
    hub.clock.move_by(61_000);
    assert_eq!(hub.asks("ba_1", "PUT", "/api/data/todo", "1").await.0, 200);
}

#[tokio::test]
async fn is_changed_by_those_it_is_shared_with_to_change() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan", "own"]);
    hub.has_tiles("ben", &["todo"]);
    let (ben, one) = (Writer::of(&session("ben")), || Data::of(&json!(1)).unwrap());
    let written = hub.boards.write(&ben, &tile("anna", "todo"), Base::Nothing, one()).await.unwrap();
    assert_eq!((written.writer.kept.as_deref(), written.person.as_deref()), (Some("ben"), Some("ben")));
    assert_eq!(hub.asks("anna", "GET", "/api/data/todo", "").await.1["by"], json!({ "id": "ben", "name": "Ben" }));
    assert_eq!(hub.asks("ben", "GET", "/api/data/todo", "").await.1["data"], Value::Null);

    let refused = async |writer: &Writer, name| hub.boards.write(writer, &tile("anna", name), Base::Any, one()).await.unwrap_err();
    let only_looks = refused(&ben, "plan").await;
    assert_eq!(only_looks.to_string(), "read_only: Anna shares this widget with you to view, not to change");
    assert_eq!(refused(&ben, "own").await.code(), "not_found");
    assert_eq!(refused(&ben, "gone").await.code(), "not_found");
    // An account that is suspended shows nothing to anybody, and does nothing.
    hub.sql("UPDATE users SET suspended_at = '2026-01-02T00:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(refused(&ben, "todo").await.code(), "not_found");
    assert_eq!(refused(&Writer::person("anna"), "todo").await.code(), "not_signed_in");
}

#[tokio::test]
async fn a_right_that_ends_while_the_data_comes_writes_nothing() {
    let hub = Arc::new(Hub::with_people().await);
    hub.has_tiles("anna", &["todo"]);
    let (sends, comes) = tokio::sync::oneshot::channel::<()>();
    let body = Body::from_stream(stream::once(async move {
        comes.await.unwrap();
        Ok::<_, std::io::Error>("1")
    }));
    let asks = {
        let hub = Arc::clone(&hub);
        tokio::spawn(async move { hub.asks("anna", "PUT", "/api/data/todo", body).await })
    };
    tokio::task::yield_now().await;
    hub.sql("DELETE FROM sessions").await;
    sends.send(()).unwrap();
    assert_eq!(code(&asks.await.unwrap()), (401, "not_signed_in"));
    assert!(hub.news().is_empty());
}

#[tokio::test]
async fn an_area_further_down_may_forbid_it() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan"]);
    // Such as: a routine writes no shared tile, and a connector only the tile that it runs.
    hub.boards.judges(|Attempt { caller, tile, writes, published }, everyone| {
        assert!(published.has(&tile.name));
        match &caller.by {
            By::Connector { .. } if &*tile.name != "todo" => Err(Refusal::forbidden("not_this_connector", "no")),
            By::Run(run) if matches!(run.kind, RunKind::Routine(_)) && !everyone.audience(&tile.owner, &tile.name)?.is_empty() => {
                assert!(writes);
                Ok(Some(Box::new(|own| if own.contents("todo")?.is_some() { Err(Refusal::forbidden("shared_widget", "no")) } else { Ok(()) })))
            }
            _ => Ok(None),
        }
    });
    assert_eq!(hub.asks("bc_1", "PUT", "/api/data/todo", "1").await.0, 200);
    assert_eq!(code(&hub.asks("bc_1", "PUT", "/api/data/plan", "1").await), (403, "not_this_connector"));
    assert_eq!(code(&hub.asks("bc_1", "GET", "/api/data/plan", "").await), (403, "not_this_connector"));
    assert_eq!(code(&hub.asks("br_routine", "PUT", "/api/data/todo", "2").await), (403, "shared_widget"));
    assert_eq!(hub.asks("br_chat", "PUT", "/api/data/todo", "3").await.0, 200);
    assert_eq!(hub.news(), ["anna/todo by Script: 1", "anna/todo by Assistant in r1 of anna: 3"]);

    // The same holds for what an area keeps beside the contents.
    let connector = Caller::new("anna", By::Connector { id: "c".into(), name: "Home".into(), token: "t".into() }, |_| Ok(true));
    let beside = async |name| hub.boards.change_for(&connector, name, |own, tile| Ok(format!("{}/{}", own.id(), tile.name))).await.map_err(|refusal| refusal.code().to_owned());
    assert_eq!(beside("todo").await, Ok("anna/todo".into()));
    assert_eq!((beside("plan").await, beside("gone").await), (Err("not_this_connector".into()), Err("unknown_widget".into())));
}

#[tokio::test]
async fn comes_from_outside_while_the_address_holds() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    let holds = Arc::new(AtomicBool::new(true));
    let still = Arc::clone(&holds);
    let push = Writer::push(move |_| if still.load(Ordering::Relaxed) { Ok(()) } else { Err(Refusal::missing("not_found", "no")) });
    let write = async |name, data: Value| hub.boards.write(&push, &tile("anna", name), Base::Any, Data::of(&data)?).await;
    assert_eq!(write("todo", json!(1)).await.unwrap().writer.kept, None);
    // Whoever has the address learns no name, nor that a tile is there.
    assert_eq!(write("plan", json!(1)).await.unwrap_err().code(), "not_found");
    let full = write("todo", json!("x".repeat(Data::MOST - 2))).await.unwrap_err().to_string();
    assert!(full.starts_with("storage_full: the owner's widgets have reached the 1 MB"), "{full}");
    holds.store(false, Ordering::Relaxed);
    assert_eq!(write("todo", json!(2)).await.unwrap_err().code(), "not_found");
    assert_eq!(hub.news(), ["anna/todo by Push: 1"]);
}

#[tokio::test]
async fn one_thing_in_it_is_changed_as_it_is_then() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo"]);
    let todo = tile("anna", "todo");
    let done = |id: &str| ItemChange::read(&json!({ "list": "items", "id": id, "set": { "done": true } }), &[]).unwrap();
    let change = async |writer: Writer, id: &str| {
        let change = done(id);
        hub.boards.change_in(&writer, &todo, move |data| change.make(data, Words::default(), None)).await
    };
    assert!(matches!(change(Writer::person("anna"), "a").await, Err(NotChanged::Item(NotMade::Gone))));
    hub.asks("anna", "PUT", "/api/data/todo", r#"{ "items": [{ "id": "a" }, { "id": "b" }] }"#).await;
    // Both press at once, and neither undoes the other's change.
    let (one, other) = tokio::join!(change(Writer::person("ben"), "a"), change(Writer::of(&session("anna")), "b"));
    let ((_, made), _) = (one.unwrap(), other.unwrap());
    let items = async || hub.asks("anna", "GET", "/api/data/todo", "").await.1["data"]["items"].clone();
    assert_eq!(items().await, json!([{ "id": "a", "done": true }, { "id": "b", "done": true }]));
    assert!(matches!(change(Writer::person("ben"), "a").await, Err(NotChanged::Item(NotMade::Made))));
    hub.boards.change_in(&Writer::person("ben"), &todo, move |data| made.take_back(data).map_err(|_| NotMade::Gone)).await.unwrap();
    assert_eq!(items().await, json!([{ "id": "a" }, { "id": "b", "done": true }]));
    let Err(NotChanged::Refused(refusal)) = change(Writer::person("carla"), "a").await else { panic!() };
    assert_eq!(refusal.code(), "not_signed_in");
}
