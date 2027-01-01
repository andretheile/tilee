//! What a person chooses for their board: a workspace of their own, one that the server makes, or none.

use axum::http::{Request, header};
use serde_json::{Value, json};

use crate::hub::{Hub, Reader, TIME, hub, refused};
use crate::provisioner::{Provisioner, failed, well};

const PAIRING: &str = "/api/me/workspace";
const TOKEN: &str = "/api/me/workspace/token";
const REQUEST: &str = "/api/me/workspace/request-managed";
const RIGHT: &str = r#"{"password":"right"}"#;

/// A server with two more people, Hana and Ivo, whose boards are on the hub. Hana manages the page account of a club. It
/// makes three workspaces, of which Anna has one.
async fn open(mode: &'static str) -> Hub {
    let hub = hub().await;
    let sessions = ["anna", "ben", "hana", "ivo"].map(|person| format!("('{}', '{person}', '{TIME}', '2099-01-01T00:00:00.000Z', NULL)", tilee_kit::secrets::hash(person)));
    let for_the_club = format!("('{}', 'hana', '{TIME}', '2099-01-01T00:00:00.000Z', 'club')", tilee_kit::secrets::hash("club"));
    hub.sql(&format!(
        "INSERT INTO users (id, handle, name, password, created_at, workspace_mode, kind) VALUES
           ('hana', 'hana', 'Hana', '', '{TIME}', 'hub', 'person'), ('ivo', 'ivo', 'Ivo', '', '{TIME}', 'hub', 'person'), ('club', 'club', 'Club', '', '{TIME}', 'hub', 'page');
         INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('hana', 'hana@example.org', 'hana@example.org', '{TIME}');
         INSERT INTO page_managers (account_id, manager_id, added_at) VALUES ('club', 'hana', '{TIME}');
         INSERT INTO sessions (hash, user_id, created_at, last_used_at, acting_as) VALUES {}, {for_the_club}",
        sessions.join(", ")
    ))
    .await;
    hub.again_with(&[("WORKSPACE_MODE", mode), ("MAX_WORKSPACES", "2")]).await
}

impl Hub {
    async fn pairing(&self, person: &str) -> Value {
        let (status, said) = self.person(person, "GET", PAIRING, "").await;
        assert_eq!(status, 200, "{said}");
        serde_json::from_str(&said).unwrap()
    }

    /// Has somebody make a token for a workspace of their own.
    async fn token(&self, person: &str) -> String {
        let (status, said) = self.person(person, "POST", TOKEN, RIGHT).await;
        assert_eq!(status, 201, "{said}");
        serde_json::from_str::<Value>(&said).unwrap()["token"].as_str().unwrap().to_owned()
    }

    async fn counts(&self, what: &str) -> i64 {
        let count = format!("SELECT count(*) FROM {what}");
        self.ask(move |everyone| everyone.db().query_one(&count, [], |row| row.get(0)).unwrap()).await
    }
}

/// How the page is told that the workspace stands, without how it sleeps.
async fn told(page: &mut Reader) -> Value {
    let mut said = page.hears("workspace").await;
    assert_eq!(said.as_object_mut().unwrap().remove("sleep").unwrap()["possible"], false);
    said
}

fn asked() -> (u16, String) {
    (202, json!({ "ok": true, "mode": "provisioned" }).to_string())
}

#[tokio::test]
async fn a_person_connects_a_workspace_of_their_own() {
    let hub = open("hybrid").await;
    let mut page = hub.page("hana").await;
    let mut pairing = json!({
        "mode": "hub", "serverMode": "hybrid", "hasToken": false, "ownToken": false, "tokenCreatedAt": null, "online": false, "lastSeen": null,
        "managedAvailable": true, "managedSlotsLeft": 1, "request": null,
    });
    assert_eq!(hub.pairing("hana").await, pairing);
    // It opens the board to whoever has it, so a session alone makes none.
    for (body, status, code) in [("", 400, "password_required"), ("{}", 400, "password_required"), (r#"{"password":"wrong"}"#, 401, "wrong_password")] {
        assert_eq!(hub.person("hana", "POST", TOKEN, body).await, refused(status, code));
    }
    assert_eq!((hub.pairing("hana").await, hub.news().await), (pairing.clone(), vec![]));

    let (status, made) = hub.person("hana", "POST", TOKEN, RIGHT).await;
    let mut made: Value = serde_json::from_str(&made).unwrap();
    let token = made["token"].take();
    let token = token.as_str().unwrap();
    assert_eq!((status, made), (201, json!({ "token": null, "hubUrl": "https://tilee.example", "createdAt": TIME, "mode": "byo" })));
    assert!(token.starts_with("bw_") && token.len() == 46);
    assert_eq!((hub.news().await, told(&mut page).await), (vec!["hana trusted".to_owned()], json!({ "online": false, "lastSeen": null, "ownMachine": true })));
    for (name, value) in [("mode", json!("byo")), ("hasToken", json!(true)), ("ownToken", json!(true)), ("tokenCreatedAt", json!(TIME))] {
        pairing[name] = value;
    }
    assert_eq!(hub.pairing("hana").await, pairing);
    assert!(hub.mails().await.is_empty(), "nobody used it yet");

    hub.kit.clock.move_by(90_000);
    let _runner = hub.connects(token, "").await.unwrap();
    assert_eq!(hub.news().await, ["hana paired", "hana arrived"]);
    assert_eq!(hub.pairing("hana").await["online"], true);
    drop(hub.connects(token, "").await.unwrap());
    let [mail] = <[_; 1]>::try_from(hub.mails().await).unwrap();
    assert_eq!((&*mail[0], &*mail[1]), ("hana@example.org", "A computer was connected to your Tilee board"));
    assert!(mail[2].contains("your board @hana at 2026-06-01 12:01:30 (UTC)"), "{}", mail[2]);
    hub.logs("workspace.own-token-first-use account=@hana").await;
}

#[tokio::test]
async fn a_new_token_ends_the_one_before_with_all_that_was_said_of_it() {
    let hub = open("byo").await;
    let old = hub.token("hana").await;
    let runner = hub.connects(&old, "").await.unwrap();
    hub.sql(&format!("INSERT INTO separate_users (user_id, marked_at) VALUES ('hana', '{TIME}')")).await;
    let mut page = hub.page("hana").await;
    hub.news().await;

    assert_eq!(hub.person("hana", "POST", TOKEN, r#"{"password":"wrong"}"#).await, refused(401, "wrong_password"));
    let new = hub.token("hana").await;
    assert!(runner.ends().await);
    assert_eq!(told(&mut page).await, json!({ "online": false, "lastSeen": TIME, "ownMachine": true }));
    assert_eq!(hub.connects(&old, "").await.err(), Some(401));
    assert_eq!(hub.counts("separate_users").await, 0);
    assert!(hub.connects(&new, "").await.is_ok());
    let news = hub.news().await;
    assert!(["hana trusted", "hana left", "hana paired", "hana arrived"].iter().all(|line| news.contains(&(*line).to_owned())), "{news:?}");
    assert_eq!(hub.mails().await.len(), 2, "for each that was used");
}

#[tokio::test]
async fn without_its_token_the_board_is_on_the_hub_again() {
    let hub = open("byo").await;
    let token = hub.token("hana").await;
    let runner = hub.connects(&token, "").await.unwrap();
    let mut page = hub.page("hana").await;
    hub.news().await;
    assert_eq!(hub.person("hana", "DELETE", TOKEN, "{}").await, refused(400, "password_required"));
    let ended = (200, json!({ "ok": true, "mode": "hub" }).to_string());
    assert_eq!(hub.person("hana", "DELETE", TOKEN, RIGHT).await, ended);
    assert!(runner.ends().await);
    assert_eq!(told(&mut page).await, json!({ "online": false, "lastSeen": TIME }));
    let news = hub.news().await;
    assert_eq!(news.iter().filter(|line| *line != "hana left").collect::<Vec<_>>(), ["hana trusted", "hana moved to the hub, Waited"]);
    assert_eq!(hub.connects(&token, "").await.err(), Some(401));
    let pairing = hub.pairing("hana").await;
    assert_eq!((&pairing["mode"], &pairing["hasToken"], &pairing["tokenCreatedAt"]), (&json!("hub"), &json!(false), &Value::Null));
    // Once more there is nothing to end, and the board does not come back again.
    assert_eq!(hub.person("hana", "DELETE", TOKEN, RIGHT).await, ended);
    assert!(hub.news().await.is_empty());
}

#[tokio::test]
async fn it_is_for_a_person_who_acts_for_themselves() {
    let hub = open("hybrid").await;
    let all = [("GET", PAIRING), ("POST", TOKEN), ("DELETE", TOKEN), ("POST", REQUEST)];
    for (method, path) in all {
        assert_eq!(hub.person("club", method, path, RIGHT).await, refused(403, "acting_for_another"), "{method} {path}");
        // A workspace makes none for itself.
        let request = Request::builder().method(method).uri(path).header(header::AUTHORIZATION, "Bearer bw_ben").body(RIGHT.into()).unwrap();
        assert_eq!(hub.sends(request).await.0, 403, "{method} {path}");
    }
    assert_eq!((hub.counts("workspace_tokens").await, hub.counts("workspace_jobs").await), (2, 0));

    // Where the server makes all workspaces, nobody has the choice, and neither where there are no boards.
    let mut hub = hub;
    for set in [&[("WORKSPACE_MODE", "provisioned")], &[("BOARDS", "off")]] {
        hub = hub.again_with(set).await;
        for (method, path) in all {
            assert_eq!(hub.person("hana", method, path, RIGHT).await, refused(404, "not_offered"), "{set:?} {method} {path}");
        }
    }
}

#[tokio::test]
async fn a_board_on_the_hub_is_given_a_workspace_while_there_is_a_place() {
    let gives = async |hub: &Hub, person: &'static str| hub.change(person, |workspaces, everyone, person| workspaces.give(everyone, person)).await.unwrap();
    // Nobody gets one where there are no boards, or where the server makes none.
    let mut hub = open("hybrid").await;
    for set in [[("BOARDS", "off"), ("WORKSPACE_MODE", "hybrid")], [("BOARDS", "on"), ("WORKSPACE_MODE", "byo")]] {
        hub = hub.again_with(&set).await;
        assert!(!gives(&hub, "hana").await, "{set:?}");
    }
    let hub = hub.again_with(&[("WORKSPACE_MODE", "hybrid")]).await;
    assert!(!gives(&hub, "anna").await && !gives(&hub, "ben").await, "they have one");
    let mut page = hub.page("hana").await;
    assert!(gives(&hub, "hana").await);
    assert_eq!(told(&mut page).await, json!({ "online": false, "lastSeen": null }));
    let job = Provisioner::at(&hub, "main").await.job().await;
    assert_eq!((&job["type"], &job["handle"]), (&json!("create"), &json!("hana")));
    assert!(!gives(&hub, "ivo").await, "the two places are taken");
    assert_eq!(hub.counts("users WHERE workspace_mode = 'hub' AND handle = 'ivo'").await, 1);
}

#[tokio::test]
async fn a_workspace_that_the_server_makes_has_no_token_of_ones_own() {
    let hub = open("hybrid").await;
    let pairing = hub.pairing("anna").await;
    assert_eq!((&pairing["mode"], &pairing["hasToken"], &pairing["ownToken"]), (&json!("provisioned"), &json!(true), &json!(false)));
    for method in ["POST", "DELETE"] {
        assert_eq!(hub.person("anna", method, TOKEN, RIGHT).await, refused(409, "managed_workspace"));
    }
    assert!(hub.connects("bw_anna", "").await.is_ok());
}

#[tokio::test]
async fn what_changes_while_the_password_is_checked_counts() {
    let hub = open("hybrid").await;
    let meanwhile = |what: &str| json!({ "password": format!("right{what}") }).to_string();
    let is_managed = meanwhile("; UPDATE users SET workspace_mode = 'provisioned' WHERE id = 'ivo'");
    assert_eq!(hub.person("ivo", "POST", TOKEN, is_managed).await, refused(409, "managed_workspace"));
    let is_out = meanwhile("; DELETE FROM sessions WHERE user_id = 'hana' AND acting_as IS NULL");
    assert_eq!(hub.person("hana", "POST", TOKEN, is_out).await, refused(401, "not_signed_in"));
    assert_eq!((hub.counts("workspace_tokens").await, hub.news().await), (2, vec![]));
}

#[tokio::test]
async fn a_person_makes_ten_tokens_a_day() {
    let hub = open("byo").await;
    for _ in 0..10 {
        hub.token("hana").await;
    }
    let last = hub.token("ben").await;
    assert_eq!(hub.person("hana", "POST", TOKEN, RIGHT).await, refused(429, "too_many_tokens"));
    assert!(hub.connects(&last, "").await.is_ok());
    hub.kit.clock.move_by(24 * 3600 * 1000);
    hub.token("hana").await;
}

#[tokio::test]
async fn somebody_asks_the_server_for_a_workspace() {
    let hub = open("hybrid").await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    let mut page = hub.page("hana").await;
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, asked());
    assert_eq!(told(&mut page).await["online"], false);
    let pairing = hub.pairing("hana").await;
    let request = json!({ "requestedAt": TIME, "endsAt": "2026-06-02T12:00:00.000Z" });
    assert_eq!((&pairing["mode"], &pairing["managedSlotsLeft"], &pairing["request"]), (&json!("provisioned"), &json!(0), &request));
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, refused(409, "already_has_workspace"));
    assert_eq!(hub.person("ivo", "POST", REQUEST, "").await, refused(409, "no_places_left"));

    let job = provisioner.does(well()).await;
    assert_eq!(job["handle"], "hana");
    // It is made, and is waited for as long as any other.
    let _runner = hub.connects(job["token"].as_str().unwrap(), "").await.unwrap();
    let pairing = hub.pairing("hana").await;
    assert_eq!((&pairing["mode"], &pairing["online"], &pairing["request"]), (&json!("provisioned"), &json!(true), &Value::Null));
    assert_eq!(hub.person("ivo", "POST", REQUEST, "").await, refused(409, "no_places_left"));
    assert_eq!(hub.news().await, ["hana trusted", "hana trusted", "hana arrived"], "it has a token, and separate users");
}

#[tokio::test]
async fn whoever_cannot_get_one_may_ask_again() {
    let hub = open("hybrid").await;
    let mut provisioner = Provisioner::at(&hub, "main").await;
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, asked());
    let mut page = hub.page("hana").await;
    provisioner.does(failed("image_missing")).await;
    assert_eq!(told(&mut page).await, json!({ "online": false, "lastSeen": null }));
    let pairing = hub.pairing("hana").await;
    assert_eq!((&pairing["mode"], &pairing["managedSlotsLeft"], &pairing["request"]), (&json!("hub"), &json!(1), &Value::Null));
    let news = hub.news().await;
    assert_eq!(&news[news.len() - 2..], ["hana moved to the hub, Waited", "hana gets no workspace, Failed"], "{news:?}");
    hub.logs("provision.request-ended account=@hana why=failed").await;
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, asked());
    assert_eq!(provisioner.job().await["handle"], "hana");
}

#[tokio::test]
async fn not_every_server_makes_workspaces_for_those_who_ask() {
    let hub = open("byo").await;
    let pairing = hub.pairing("hana").await;
    assert_eq!((&pairing["managedAvailable"], &pairing["managedSlotsLeft"]), (&json!(false), &json!(0)));
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, refused(409, "managed_unavailable"));
    let hub = hub.again_with(&[("WORKSPACE_MODE", "hybrid"), ("PROVISIONER_SOCKET", "")]).await;
    assert_eq!(hub.pairing("hana").await["managedAvailable"], false);
    assert_eq!(hub.person("hana", "POST", REQUEST, "").await, refused(409, "managed_unavailable"));
}
