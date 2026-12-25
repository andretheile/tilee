use serde_json::{Value, json};
use tilee_kit::secrets;
use tilee_storage::Access;

use crate::world::{As, Hears, Said, World, key};

const ANNA: As = As::Person("anna");
const BEN: As = As::Person("ben");
const WORKSPACE: As = As::Workspace("anna");

/// Where each asks Anna's tile, and by what right.
const OWN: (As, &str) = (ANNA, "/api/queries/runs");
const SHARED: (As, &str) = (BEN, "/api/shared/anna/runs/queries");
const PAGE: (As, &str) = (As::Nobody, "/api/pages/anna/queries/runs");
const LINK: (As, &str) = (As::Nobody, "/api/public/token/queries");

fn rows() -> Value {
    json!({ "columns": [{ "name": "km", "type": "float8" }], "rows": [[42.5]], "more": false })
}

impl World {
    /// Anna's workspace has a database, and its runner is there. Her tile is shared with Ben, on her page, and by a link.
    async fn with_database() -> (Self, Hears) {
        let world = Self::new().await;
        world
            .does(
                "INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z');
                 INSERT INTO pages VALUES ('anna', 1, '', 0, 0, 0, '2026-01-01T00:00:00.000Z');",
            )
            .await;
        let says = json!({ "secrets": [], "publicKey": key("a"), "protected": true });
        world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", says).await.ok();
        world.asks(WORKSPACE, "PUT", "/api/workspace/usage", json!({ "files": 1, "database": 1, "limit": 9, "over": false })).await.ok();
        let queries = json!({ "all": { "sql": "select km from weekly" }, "one": { "sql": "select km from weekly where week = $1", "params": ["date"] } });
        world.has_tiles("anna", &[("runs", json!({ "title": "Runs", "queries": queries }))]).await;
        let shares = world.kit.change_all(|everyone| {
            everyone.share_person("anna", "runs", "ben", Access::View)?;
            everyone.set_audience("anna", "runs", &[], None, Some(true))?;
            everyone.create_link("anna", "runs", "token", &secrets::hash("token"))?;
            Ok(())
        });
        shares.await.unwrap();
        let runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
        (world, runner)
    }

    async fn query(&self, (who, path): (As<'_>, &str), query: &str, values: Value) -> Said {
        self.asks(who, "POST", &format!("{path}/{query}"), json!({ "params": values })).await
    }

    /// The runner answers the next question, after this was done.
    async fn answers(&self, runner: &mut Hears, answer: Value, meanwhile: &str) {
        let id = runner.task().await["id"].as_str().unwrap().to_owned();
        self.does(meanwhile).await;
        self.asks(WORKSPACE, "POST", &format!("/api/workspace/db-answers/{id}"), answer).await.ok();
    }
}

#[tokio::test]
async fn whoever_sees_a_tile_has_its_questions_answered_until_they_do_not() {
    let (world, mut runner) = World::with_database().await;
    let first = tokio::join!(world.query(OWN, "all", json!([])), world.answers(&mut runner, rows(), "")).0.ok();
    assert_eq!((&first["rows"], &first["stale"]), (&json!([[42.5]]), &json!(false)));
    // The others get the same answer: the workspace is not asked again so soon.
    for by in [SHARED, PAGE, LINK] {
        assert_eq!(world.query(by, "all", json!([])).await.ok(), first);
        assert_eq!(world.query(by, "none", json!([])).await.code(), (404, "unknown_query"));
    }
    // Whoever is signed in sees what is on a page, too, so that ends before what is shared with Ben.
    for (number, (by, ends)) in [(LINK, "DELETE FROM public_links"), (PAGE, "UPDATE pages SET enabled = 0"), (SHARED, "DELETE FROM person_shares")].into_iter().enumerate() {
        let week = json!([format!("2026-12-0{}", number + 1)]);
        let late = tokio::join!(world.query(by, "one", week.clone()), world.answers(&mut runner, rows(), ends)).0;
        assert_eq!(late.code(), (404, "not_found"), "{}", by.1);
        assert_eq!(world.query(by, "all", json!([])).await.code(), (404, "not_found"));
        // Its owner has the answer.
        assert_eq!(world.query(OWN, "one", week).await.ok()["rows"], json!([[42.5]]));
    }
}

/// Its runner has a tile drawn for whoever builds it, with what the draft's questions answer.
#[tokio::test]
async fn a_workspace_asks_as_its_owner_does() {
    let (world, mut runner) = World::with_database().await;
    let own = (WORKSPACE, OWN.1);
    let given = tokio::join!(world.query(own, "all", json!([])), world.answers(&mut runner, rows(), "")).0.ok();
    assert_eq!(given["rows"], json!([[42.5]]));
    assert_eq!(world.query(own, "none", json!([])).await.code(), (404, "unknown_query"));
    assert_eq!(world.query((WORKSPACE, SHARED.1), "all", json!([])).await.status, 403);
}

#[tokio::test]
async fn why_a_query_fails_is_its_owners_business() {
    let (world, mut runner) = World::with_database().await;
    let refused = json!({ "error": { "code": "sql_error", "message": "no column \"km\"" } });
    for by in [SHARED, PAGE, LINK] {
        let failed = tokio::join!(world.query(by, "all", json!([])), world.answers(&mut runner, refused.clone(), "")).0;
        assert_eq!(failed.code(), (502, "query_failed"));
        assert!(!failed.body.to_string().contains("km"));
    }
    let faults = async || world.gets(ANNA, "/api/check").await.ok()["runtimeErrors"].clone();
    assert_eq!(faults().await, json!([]));
    let failed = tokio::join!(world.query(OWN, "all", json!([])), world.answers(&mut runner, refused.clone(), "")).0;
    assert_eq!((failed.code(), &failed.body["error"]["message"]), ((400, "sql_error"), &json!("no column \"km\"")));
    assert_eq!(faults().await[0]["message"], "Query “all” failed: no column \"km\"");
    tokio::join!(world.query(OWN, "all", json!([])), world.answers(&mut runner, rows(), "")).0.ok();
    assert_eq!(faults().await, json!([]));
}

#[tokio::test]
async fn whoever_gives_up_ends_the_question_for_nobody() {
    let (world, mut runner) = World::with_database().await;
    tokio::select! {
        _ = world.query(OWN, "all", json!([])) => unreachable!("nobody answered yet"),
        task = runner.task() => {
            // The next one waits for the same answer.
            let path = format!("/api/workspace/db-answers/{}", task["id"].as_str().unwrap());
            let (given, taken) = tokio::join!(world.query(OWN, "all", json!([])), world.asks(WORKSPACE, "POST", &path, rows()));
            taken.ok();
            assert_eq!(given.ok()["rows"], json!([[42.5]]));
        }
    }
}
