use serde_json::{Value, json};
use tilee_workspaces::Trusted;

use crate::world::{As, Said, World, key, ok, sealed};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const AT: &str = "2026-12-24T08:00:00.000Z";

impl World {
    /// The administrator marks Anna's workspace.
    async fn marks_anna(&self) {
        self.does("INSERT INTO separate_users (user_id, marked_at) VALUES ('anna', '2026-01-01T00:00:00.000Z')").await;
    }

    async fn reports(&self, names: &[&str], is_protected: bool) -> Said {
        let secrets: Vec<_> = names.iter().map(|name| json!({ "name": name, "updatedAt": AT })).collect();
        self.asks(WORKSPACE, "PUT", "/api/workspace/secrets", json!({ "secrets": secrets, "publicKey": key("a"), "protected": is_protected })).await
    }

    /// Whether the workspace is said to keep secrets, and if not, why.
    async fn keeps(&self) -> (bool, Value) {
        let list = self.gets(ANNA, "/api/secrets").await.ok();
        assert_eq!(self.workbench.is_protected("anna").await.unwrap(), list["available"].as_bool().unwrap());
        (list["available"].as_bool().unwrap(), list["reason"].clone())
    }

    async fn sets(&self, name: &str) -> Said {
        self.asks(ANNA, "PUT", &format!("/api/secrets/{name}"), sealed(40)).await
    }
}

fn weather() -> Value {
    json!({ "title": "Weather", "refresh": { "command": "./refresh.mjs", "every": "1h", "secrets": ["WEATHER_KEY", "SHARED_TOKEN"] } })
}

#[tokio::test]
async fn a_page_sees_what_is_set_who_uses_it_and_what_is_missing() {
    let world = World::new().await;
    world.marks_anna().await;
    let mut at_home = weather();
    at_home["runsAt"] = json!("home");
    world.sends_board("anna", "draft", &[("weather", weather()), ("rain", weather()), ("plug", at_home)]).await;
    let _runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
    let mut page = world.page("anna").await;
    assert_eq!(world.reports(&["WEATHER_KEY", "UNUSED_KEY"], true).await.ok(), json!({ "ok": true, "stored": true }));
    assert_eq!(world.told(&mut page).await, ["secrets", "agents"]);
    // The same again, in another order.
    world.reports(&["UNUSED_KEY", "WEATHER_KEY"], true).await.ok();
    assert_eq!(world.told(&mut page).await, Vec::<String>::new());

    let list = world.gets(ANNA, "/api/secrets").await.ok();
    let missing = json!([{ "name": "SHARED_TOKEN", "widgets": ["rain", "weather"] }]);
    assert_eq!(
        list,
        json!({
            "available": true, "reason": null, "wanted": missing, "publicKey": key("a"), "workspace": { "online": true, "lastSeen": list["workspace"]["lastSeen"] },
            "secrets": [{ "name": "UNUSED_KEY", "updatedAt": AT, "usedBy": [] }, { "name": "WEATHER_KEY", "updatedAt": AT, "usedBy": ["rain", "weather"] }],
        })
    );
    // An agent there learns the names.
    let names = json!([{ "name": "UNUSED_KEY" }, { "name": "WEATHER_KEY" }]);
    assert_eq!(world.gets(WORKSPACE, "/api/workspace/secrets").await.ok(), json!({ "available": true, "secrets": names, "wanted": missing, "connectors": [] }));

    world.reports(&["WEATHER_KEY"], true).await.ok();
    assert_eq!(world.told(&mut page).await, ["secrets"]);
}

#[tokio::test]
async fn a_value_is_passed_on_once_and_the_page_hears_how_it_went() {
    let world = World::new().await;
    world.marks_anna().await;
    let mut runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
    world.reports(&[], true).await.ok();
    let mut page = world.page("anna").await;
    let asked = world.sets("WEATHER_KEY").await;
    let task = runner.task().await;
    assert_eq!((asked.status, asked.body), (202, json!({ "trigger": task["id"] })));
    let mut expected = sealed(40);
    (expected["id"], expected["type"], expected["name"]) = (task["id"].clone(), json!("secret-set"), json!("WEATHER_KEY"));
    assert_eq!(task, expected);
    let result = format!("/api/workspace/triggers/{}/result", task["id"].as_str().unwrap());
    assert_eq!(world.asks(WORKSPACE, "POST", &result, json!({ "ok": true, "message": "Kept." })).await.ok(), ok());
    assert_eq!(page.next().await.unwrap(), ("trigger".to_owned(), json!({ "id": task["id"], "type": "secret-set", "name": "WEATHER_KEY", "ok": true, "message": "Kept." })));

    assert_eq!(world.asks(ANNA, "DELETE", "/api/secrets/WEATHER_KEY", Value::Null).await.status, 202);
    let task = runner.task().await;
    assert_eq!(task, json!({ "id": task["id"], "type": "secret-delete", "name": "WEATHER_KEY" }));
    assert_eq!(world.sets("PATH").await.code(), (400, "invalid_name"));

    let names: Vec<_> = (0..50).map(|n| format!("KEY_{n}")).collect();
    world.reports(&names.iter().map(String::as_str).collect::<Vec<_>>(), true).await.ok();
    assert_eq!((world.sets("NEW_KEY").await.code(), world.sets("KEY_7").await.status), ((409, "too_many_secrets"), 202));
}

#[tokio::test]
async fn only_a_workspace_with_separate_users_keeps_any() {
    let world = World::new().await;
    let not_protected = (false, json!("not_protected"));
    world.sends_board("anna", "draft", &[("weather", weather())]).await;
    // An agent could send this report: without the administrator's mark it says nothing.
    world.reports(&["WEATHER_KEY"], true).await.ok();
    assert_eq!(world.keeps().await, not_protected);
    world.does("DELETE FROM workspace_state").await;
    world.marks_anna().await;
    assert_eq!(world.keeps().await, (true, Value::Null));

    let mut page = world.page("anna").await;
    assert_eq!(world.reports(&["WEATHER_KEY"], false).await.ok(), json!({ "ok": true, "stored": false }));
    assert_eq!((world.told(&mut page).await, world.keeps().await), (vec!["secrets".to_owned(), "agents".to_owned()], not_protected));
    let list = world.gets(ANNA, "/api/secrets").await.ok();
    assert_eq!((&list["secrets"], &list["publicKey"], list["wanted"].as_array().unwrap().len()), (&json!([]), &Value::Null, 2));
    assert_eq!(world.gets(WORKSPACE, "/api/workspace/secrets").await.ok()["secrets"], json!([]));
    for method in ["PUT", "DELETE"] {
        assert_eq!(world.asks(ANNA, method, "/api/secrets/WEATHER_KEY", sealed(40)).await.code(), (409, "workspace_not_protected"));
    }
    world.reports(&["WEATHER_KEY"], true).await.ok();
    assert_eq!((world.told(&mut page).await, world.keeps().await), (vec!["secrets".to_owned(), "agents".to_owned()], (true, Value::Null)));
    world.does("DELETE FROM separate_users").await;
    assert_eq!(world.keeps().await, (false, json!("not_protected")));
    world.kit.tell(&Trusted { account: "anna".into() });
    assert_eq!(world.told(&mut page).await, ["secrets", "agents"]);
}

#[tokio::test]
async fn one_on_its_persons_own_computer_is_believed_since_its_token_was_made() {
    let world = World::new().await;
    world.does("UPDATE users SET workspace_mode = 'byo'").await;
    world.reports(&["WEATHER_KEY"], true).await.ok();
    assert_eq!(world.keeps().await, (true, Value::Null));
    let later = world.kit.clock.now() + std::time::Duration::from_secs(1);
    world.does(&format!("UPDATE workspace_tokens SET created_at = '{later}'")).await;
    assert_eq!(world.keeps().await, (false, json!("not_reported")));
    world.kit.clock.move_by(2000);
    world.reports(&["WEATHER_KEY"], true).await.ok();
    assert_eq!(world.keeps().await, (true, Value::Null));
}

#[tokio::test]
async fn one_that_never_said_has_to_be_started_or_brought_up_to_date() {
    let world = World::new().await;
    world.marks_anna().await;
    assert_eq!((world.keeps().await, world.sets("WEATHER_KEY").await.code()), ((false, json!("not_reported")), (409, "workspace_offline")));
    let _runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
    assert_eq!((world.keeps().await, world.sets("WEATHER_KEY").await.code()), ((false, json!("not_reported")), (409, "workspace_not_protected")));
}

#[tokio::test]
async fn the_key_goes_with_the_runner_and_the_names_stay() {
    let world = World::new().await;
    world.marks_anna().await;
    let runner = world.hears(WORKSPACE, "/api/workspace/triggers").await;
    world.reports(&["WEATHER_KEY"], true).await.ok();
    drop(runner);
    let mut page = world.page("anna").await;
    world.told(&mut page).await;
    let list = world.gets(ANNA, "/api/secrets").await.ok();
    assert_eq!(
        (&list["available"], &list["publicKey"], &list["secrets"][0]["name"], &list["workspace"]["online"]),
        (&json!(true), &Value::Null, &json!("WEATHER_KEY"), &json!(false))
    );
    assert_eq!(world.sets("WEATHER_KEY").await.code(), (409, "workspace_offline"));
}

#[tokio::test]
async fn a_report_has_names_and_times_and_the_key_and_nothing_else() {
    let world = World::new().await;
    world.marks_anna().await;
    let secret = json!({ "name": "WEATHER_KEY", "updatedAt": AT });
    let with = |value: &Value, name: &str, what: Value| {
        let mut value = value.clone();
        value[name] = what;
        value
    };
    let good = json!({ "secrets": [secret], "publicKey": key("a"), "protected": true });
    for bad in [
        with(&good, "secrets", json!([with(&secret, "value", json!("in the open"))])),
        with(&good, "secrets", json!([with(&secret, "updatedAt", json!("in the open"))])),
        with(&good, "secrets", json!([with(&secret, "name", json!("PATH"))])),
        with(&good, "secrets", json!([secret, secret])),
        with(&good, "values", json!({ "WEATHER_KEY": "in the open" })),
        with(&good, "publicKey", with(&key("a"), "d", json!("in the open"))),
        with(&good, "publicKey", Value::Null),
        with(&good, "protected", json!("yes")),
    ] {
        let refused = world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", bad).await;
        assert_eq!(refused.code(), (400, "invalid_body"));
        assert!(!refused.body.to_string().contains("in the open"), "{}", refused.body);
    }
    assert_eq!(world.keeps().await, (false, json!("not_reported")));
    assert_eq!(world.asks(ANNA, "PUT", "/api/workspace/secrets", good).await.code(), (403, "token_required"));
    for method in ["PUT", "DELETE"] {
        assert_eq!(world.asks(WORKSPACE, method, "/api/secrets/WEATHER_KEY", sealed(40)).await.code(), (403, "token_not_allowed"));
    }
}

#[tokio::test]
async fn an_agent_learns_what_the_connectors_have_too() {
    let world = World::new().await;
    let mut at_home = weather();
    at_home["runsAt"] = json!("home");
    world.sends_board("anna", "draft", &[("plug", at_home)]).await;
    world
        .does(&format!(
            "INSERT INTO connectors (id, user_id, name, hash, created_at) VALUES ('cn_1', 'anna', 'home', 'x', '{AT}');
         INSERT INTO connector_secret_reports (connector_id, names, reported_at) VALUES ('cn_1', '[{{\"name\":\"WEATHER_KEY\",\"updatedAt\":\"{AT}\"}}]', '{AT}');"
        ))
        .await;
    let connector = json!({ "name": "home", "secrets": [{ "name": "WEATHER_KEY" }], "wanted": [{ "name": "SHARED_TOKEN", "widgets": ["plug"] }] });
    assert_eq!(world.gets(WORKSPACE, "/api/workspace/secrets").await.ok(), json!({ "available": false, "secrets": [], "wanted": [], "connectors": [connector] }));
}
