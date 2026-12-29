//! All accounts, as those who run the server see them.

use serde_json::{Value, json};
use tilee_kit::live::Topic;

use crate::world::{PASSWORD, World};

const ALL: &str = "/api/admin/accounts";
const MODEL: &str = "/api/admin/model";
const REMOVALS: &str = "/api/admin/workspace-removals";

#[tokio::test]
async fn an_administrator_sees_every_account_from_their_own_board() {
    let world = World::new().await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    world.does(
        "INSERT INTO invites (id, hash, made_by, created_at, expires_at, used_at, used_by) VALUES
           ('i1', 'h1', '2', '2026-12-01T00:00:00.000Z', '2026-12-08T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '1');
         INSERT INTO onboarding (user_id, state, created_at, connected_at) VALUES ('4', 'done', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
         INSERT INTO workspace_state (user_id, last_seen_at) VALUES ('4', '2026-12-03T00:00:00.000Z');
         INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('3', '2', '2026-12-02T00:00:00.000Z');
         UPDATE users SET builder_off_at = '2026-12-03T00:00:00.000Z', created_at = '2026-12-02T00:00:00.000Z' WHERE id = '4';
         UPDATE users SET suspended_at = '2026-12-03T00:00:00.000Z' WHERE id = '1';",
    );
    let all = berta.sees(ALL).await;
    let of = |handle: &str| all["accounts"].as_array().unwrap().iter().find(|account| account["handle"] == handle).unwrap().clone();
    assert_eq!((&all["maxAccounts"], &all["removals"], all.get("terms")), (&json!(1000), &json!([]), None));
    assert_eq!(all["accounts"][0]["handle"], "carl", "the newest first");
    let hub = json!({ "mode": "hub", "sleep": null, "runnerSeen": null, "setup": null, "agentConnected": null });
    assert_eq!(
        of("anna"),
        json!({ "handle": "anna", "name": "Anna A.", "kind": "person", "managers": [], "address": { "display": "Anna@example.org", "confirmedAt": "2026-12-01T00:00:00.000Z" },
                "came": { "how": "invitation", "by": "berta", "recorded": true }, "createdAt": "2026-12-01T00:00:00.000Z", "workspace": hub,
                "lastSeen": "2026-12-24T07:30:00.000Z", "state": "suspended", "admin": false, "builder": true })
    );
    let choir = of("choir");
    assert_eq!((&choir["managers"], &choir["came"], choir.get("builder"), &choir["admin"]), (&json!(["anna", "berta"]), &json!({ "how": "page" }), None, &json!(false)));
    let carl = of("carl");
    assert_eq!((&carl["came"], &carl["builder"], &carl["state"]), (&json!({ "how": "invitation", "by": null, "recorded": false }), &json!(false), &json!("active")));
    let workspace = json!({ "mode": "byo", "sleep": null, "runnerSeen": "2026-12-03T00:00:00.000Z", "setup": { "state": "ready", "step": null, "requestedAt": null, "since": null, "message": null }, "agentConnected": true });
    assert_eq!(carl["workspace"], workspace);
    assert_eq!((&of("berta")["admin"], &of("berta")["came"]), (&json!(true), &json!({ "how": "registration" })));

    // While they act for a page account, whoever looks at their screen finds nothing of others.
    berta.acts_for("choir").await;
    let paths = [("GET", ALL.to_owned()), ("GET", format!("{ALL}/carl/deletion")), ("DELETE", format!("{ALL}/carl")), ("DELETE", format!("{REMOVALS}/dora"))];
    for (method, path) in &paths {
        for (who, status, code) in [(&berta, 403, "not_admin"), (&anna, 401, "not_signed_in"), (&world.browser_of("carl"), 403, "not_admin")] {
            let refused = who.asks(method, path, json!(null)).await;
            assert_eq!((refused.status, refused.code()), (status, code), "{method} {path}");
        }
    }
}

#[tokio::test]
async fn it_says_who_did_not_accept_the_terms_that_there_are() {
    let folder = tempfile::tempdir().unwrap();
    let terms = folder.path().join("terms.md");
    std::fs::write(&terms, "Be kind.").unwrap();
    let world = World::with(&[("TERMS_FILE", terms.to_str().unwrap())]).await;
    let without = async || world.browser_of("berta").sees(ALL).await["terms"].clone();
    let named = |people: &[(&str, &str)]| json!(people.iter().map(|(handle, name)| json!({ "handle": handle, "name": name })).collect::<Vec<Value>>());
    assert_eq!(without().await, json!({ "count": 3, "people": named(&[("anna", "Anna A."), ("berta", "Berta"), ("carl", "Carl")]) }));
    world.is_being_deleted("1");
    world.does("UPDATE users SET suspended_at = '2026-12-03T00:00:00.000Z' WHERE id = '4'");
    assert_eq!(without().await, json!({ "count": 1, "people": named(&[("berta", "Berta")]) }));
}

#[tokio::test]
async fn they_delete_one_with_what_goes_with_it() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    let preview = async |handle: &str| berta.sees(&format!("{ALL}/{handle}/deletion")).await;
    let workspaces = json!([{ "handle": "anna", "mode": "hub" }, { "handle": "choir", "mode": "hub" }]);
    assert_eq!(preview("Anna").await, json!({ "handle": "anna", "kind": "person", "pageAccounts": ["choir"], "workspaces": workspaces, "sharedTiles": 0, "refusal": null }));
    let own = preview("berta").await;
    let deletes = async |handle: &str, body: Value| berta.asks("DELETE", &format!("{ALL}/{handle}"), body).await;
    let sure = |handle: &str, password: &str, with: Value| json!({ "handle": handle, "password": password, "pageAccounts": with });
    for (handle, body, status, code) in [
        ("nobody", sure("nobody", PASSWORD, json!([])), 404, "unknown_account"),
        ("berta", sure("berta", PASSWORD, json!([])), 409, "administrator"),
        ("anna", sure("anna", PASSWORD, json!([])), 409, "last_manager"),
        ("anna", sure("ana", PASSWORD, json!(["choir"])), 400, "handle_mismatch"),
        ("anna", sure("anna", "not the password", json!(["choir"])), 401, "bad_credentials"),
        ("anna", sure("anna", PASSWORD, json!(["club"])), 409, "page_accounts_changed"),
        ("anna", sure("anna", PASSWORD, json!("choir")), 400, "invalid_body"),
        ("anna", json!({ "handle": "anna", "password": PASSWORD, "extra": 1 }), 400, "invalid_body"),
    ] {
        let refused = deletes(handle, body).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{handle}: {}", refused.body);
        if code == "administrator" {
            assert_eq!(own["refusal"], json!({ "code": code, "message": refused.body["error"]["message"] }));
        }
    }

    let heard = world.hears();
    let deleted = deletes("anna", sure(" Anna", PASSWORD, json!(["choir"]))).await;
    assert_eq!((deleted.status, &deleted.body), (202, &json!({ "deleted": ["anna", "choir"] })));
    world.kit.work.settled().await;
    assert_eq!(heard.lock().unwrap().iter().filter(|event| *event == "operators invitations").count(), 1);
    assert_eq!(world.log()[0], "account.deleting account=@1 by=\"admin @2\" with=@3");
    let [mail] = &world.letters().await[..] else { panic!("one mail") };
    assert!(mail.text.contains("was deleted by the person who runs Tilee."), "{}", mail.text);
    assert_eq!(world.kit.live.hearing(&Topic::Account("1".into())), 0);

    // One that is on its way says so, and is not begun twice.
    world.is_being_deleted("4");
    let refused = deletes("carl", sure("carl", PASSWORD, json!([]))).await;
    assert_eq!((refused.status, refused.code(), &preview("carl").await["refusal"]["code"]), (409, "deleting", &json!("deleting")));
}

#[tokio::test]
async fn a_workspace_waits_until_somebody_says_that_they_removed_it() {
    let world = World::new().await;
    let berta = world.browser_of("berta");
    world.does("INSERT INTO workspace_removals (handle, deleted_at, since, until, reason) VALUES ('dora', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', '2026-12-27T00:00:00.000Z', 'no_provisioner')");
    let waiting = berta.sees(ALL).await["removals"].clone();
    assert_eq!((&waiting[0]["handle"], &waiting[0]["reason"]), (&json!("dora"), &json!("no_provisioner")));
    assert!(waiting[0]["command"].as_str().unwrap().contains("remove-workspace dora"));
    let removed = async |handle: &str| berta.asks("DELETE", &format!("{REMOVALS}/{handle}"), json!(null)).await;
    assert_eq!(removed("anna").await.code(), "unknown_removal");
    let done = removed("Dora").await;
    assert_eq!((done.status, &done.body["removals"]), (200, &json!([])));
    assert_eq!(removed("dora").await.status, 404);
}

#[tokio::test]
async fn an_administrator_decides_who_may_use_the_model_of_the_server() {
    let world = World::with(&[("MODEL_URL", "http://127.0.0.1:9"), ("MODEL_NAME", "org/glimmer:30b")]).await;
    let (anna, berta) = (world.browser_of("anna"), world.browser_of("berta"));
    let who = |all: &Value| {
        let given = all["accounts"].as_array().unwrap().iter().filter(|account| account["model"] == true).map(|account| account["handle"].as_str().unwrap().to_owned());
        (all["model"].clone(), given.collect::<Vec<_>>())
    };
    let model = |for_chosen: bool| json!({ "name": "org/glimmer:30b", "forChosen": for_chosen });
    assert_eq!(who(&berta.sees(ALL).await), (model(false), vec![]));
    let gives = async |handle: &str, on: bool| who(&berta.asks("PUT", &format!("{ALL}/{handle}/model"), json!({ "on": on })).await.body);
    assert_eq!(gives("choir", true).await, (model(false), vec!["choir".to_owned()]));
    assert_eq!(who(&berta.asks("PUT", MODEL, json!({ "forChosen": true })).await.body), (model(true), vec!["choir".to_owned()]));
    assert_eq!([world.may_use_model("1").await, world.may_use_model("3").await], [false, true]);
    // Whoever may not has no plain chat with it either, which their open pages hear.
    assert_eq!(anna.sees("/api/me").await.get("plainChat"), None);
    world.kit.work.settled().await;
    let heard = world.hears();
    gives("anna", true).await;
    world.kit.work.settled().await;
    let mut told = heard.lock().unwrap().clone();
    told.sort();
    // Their list of AIs is another one, too.
    assert_eq!((&told[..], &anna.sees("/api/me").await["plainChat"]), (&["1 agents", "1 server-ai"].map(str::to_owned)[..], &json!(true)));
    gives("anna", false).await;
    assert_eq!(gives("choir", false).await, (model(true), vec![]));
    assert!(!world.may_use_model("3").await);
    for (browser, path, body, status, code) in [
        (&berta, format!("{ALL}/nobody/model"), json!({ "on": true }), 404, "unknown_account"),
        (&anna, format!("{ALL}/anna/model"), json!({ "on": true }), 403, "not_admin"),
        (&anna, MODEL.to_owned(), json!({ "forChosen": false }), 403, "not_admin"),
        (&berta, MODEL.to_owned(), json!({ "on": true }), 400, "invalid_body"),
    ] {
        let refused = browser.asks("PUT", &path, body).await;
        assert_eq!((refused.status, refused.code()), (status, code), "{path}");
    }
    // A server without one.
    let world = world.again(&[]).await;
    let refused = world.browser_of("berta").asks("PUT", MODEL, json!({ "forChosen": false })).await;
    assert_eq!((refused.status, refused.code()), (404, "no_model"));
    assert_eq!(world.browser_of("berta").sees(ALL).await.get("model"), None);
}
