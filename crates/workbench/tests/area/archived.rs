//! What an account's archive has of the workbench.

use serde_json::{Map, Value, json};
use tilee_kit::Time;
use tilee_kit::archive::{About, How, Item, With};
use tilee_workbench::archive;

use crate::world::{As, World, key};

const ANNA: As = As::Person("anna");
const WORKSPACE: As = As::Workspace("anna");
const AT: &str = "2026-12-24T08:00:00.000Z";
const PLAIN: With = With { tokens: false, logins: false };
const ENCRYPTED: With = With { tokens: true, logins: false };
const SECRET: &str = "abcdefghijklmnopqrstuvwxyz-_ABCDEFGHIJKLMNO";

impl World {
    async fn archive(&self, with: With) -> Value {
        archive().take(&self.kit, "anna", with).await.unwrap().write().unwrap().into()
    }

    async fn about(&self) -> About {
        archive().take(&self.kit, "anna", PLAIN).await.unwrap().about(PLAIN, Time(0))
    }

    /// Puts an archive into an account. What was left out of it, and what came back that the account did not have.
    async fn takes_in(&self, account: &str, file: &Value, is_restore: bool, with: With) -> [Vec<Item>; 2] {
        let read = read(file).unwrap();
        let (judged, how) = (read.clone(), How::new(&self.kit, account.into(), is_restore, with, None));
        let (says, how) = self.kit.look_at_all(move |everyone| Ok((judged.says(everyone, &how)?, how))).await.unwrap();
        read.put(&self.kit, how).await.unwrap();
        [says.left_out, says.brought_back]
    }

    /// Whether a tile takes what is sent to this address.
    async fn hears_at(&self, secret: &Value) -> bool {
        let path = format!("/api/push/{}", secret.as_str().unwrap());
        self.sends(As::Nobody, "POST", &path, b"{}".to_vec()).await.status() == 204
    }

    /// Anna has the project `coach`, and has set one of its settings.
    async fn has_project(&self) {
        let lock = format!("coach==1.0.0 --hash=sha256:{}\n", "a".repeat(64));
        let asked = json!({ "kind": "add", "source": "packages", "name": "coach", "package": "coach", "lock": lock, "hosts": [], "purpose": "Coaching" });
        let ask = async |asked: &Value| self.asks(WORKSPACE, "POST", "/api/workspace/projects/requests", asked.clone()).await.ok()["id"].as_str().unwrap().to_owned();
        let id = ask(&asked).await;
        self.asks(ANNA, "POST", &format!("/api/projects/requests/{id}/approve"), Value::Null).await.ok();
        self.asks(WORKSPACE, "POST", &format!("/api/workspace/projects/requests/{id}/done"), json!({ "ok": true })).await.ok();
        let hash = tilee_rules::hash::Sha256::of(&lock);
        let settings = json!({ "optional": [{ "env": "COACH_NAME", "type": "text", "default": "Ondrix" }, { "env": "COACH_HOME", "type": "text" }] });
        let contract = json!({ "lock": hash, "found": true, "problem": null, "settings": settings, "settingsProblem": null, "commands": null, "commandsProblem": null });
        let state = json!({ "name": "coach", "state": "ready", "commit": null, "lock": hash, "env": "python", "message": null, "contract": contract });
        self.asks(WORKSPACE, "PUT", "/api/workspace/projects/state", json!({ "projects": [state] })).await.ok();
        self.asks(ANNA, "PUT", "/api/projects/coach/settings", json!({ "values": { "COACH_NAME": "Kai" } })).await.ok();
        // And its workspace asks for another one.
        let mut other = asked;
        other["name"] = "other".into();
        ask(&other).await;
    }

    async fn projects(&self) -> [usize; 2] {
        let shown = self.gets(ANNA, "/api/projects").await.ok();
        ["projects", "requests"].map(|which| shown[which].as_array().unwrap().iter().filter(|one| one["status"] != "applied").count())
    }
}

fn read(file: &Value) -> Result<tilee_kit::archive::Read, String> {
    let file: Map<String, Value> = serde_json::from_value(file.clone()).unwrap();
    archive().read(file)
}

/// The two archives of a tile with an address: one that is encrypted, and one that anybody can read.
async fn with_address() -> (World, [Value; 2]) {
    let world = World::new().await;
    for account in ["anna", "ben"] {
        world.has_tiles(account, &[("todo", json!({ "title": "To do" }))]).await;
    }
    world.asks(ANNA, "POST", "/api/widgets/todo/push-address", Value::Null).await.ok();
    let files = [world.archive(ENCRYPTED).await, world.archive(PLAIN).await];
    (world, files)
}

fn of_todo(what: &str) -> Vec<Item> {
    vec![Item { tile: Some("todo".into()), text: format!("the push address of \"todo\" {what}") }]
}

#[tokio::test]
async fn an_address_comes_back_where_it_was_and_is_said_to() {
    let (world, [file, plain]) = with_address().await;
    let secret = &file["pushAddresses"][0]["token"];
    assert_eq!((&plain["pushAddresses"][0]["token"], &plain["pushAddresses"][0]["widget"]), (&Value::Null, &json!("todo")));
    assert!(world.hears_at(secret).await);
    assert!(world.about().await.is_content);
    assert_eq!(world.takes_in("anna", &file, true, ENCRYPTED).await, [vec![], vec![]]);
    assert_eq!(world.archive(ENCRYPTED).await, file);

    world.asks(ANNA, "POST", "/api/widgets/todo/push-address", Value::Null).await.ok();
    assert!(!world.hears_at(secret).await);
    assert_eq!(world.takes_in("anna", &file, true, ENCRYPTED).await, [vec![], of_todo("that the archive holds works again, in place of the one it has now")]);
    assert!(world.hears_at(secret).await);

    world.asks(ANNA, "DELETE", "/api/widgets/todo/push-address", Value::Null).await.ok();
    assert!(!world.about().await.is_content);
    assert_eq!(world.takes_in("anna", &file, true, ENCRYPTED).await, [vec![], of_todo("that the archive holds works again")]);
    assert!(world.hears_at(secret).await);
}

#[tokio::test]
async fn an_address_is_another_one_where_its_secret_is_not_believed_or_is_somebody_elses() {
    let (world, [file, plain]) = with_address().await;
    let secret = &file["pushAddresses"][0]["token"];
    let anew = of_todo("is made anew (the archive was not encrypted, so no token is taken from it): whatever sends to the old one must get the new one");
    for file in [&file, &plain] {
        assert_eq!(world.takes_in("anna", file, true, PLAIN).await, [anew.clone(), vec![]]);
        let now = &world.archive(ENCRYPTED).await["pushAddresses"][0];
        assert!(!world.hears_at(secret).await && world.hears_at(&now["token"]).await);
        assert_eq!(now["createdAt"], file["pushAddresses"][0]["createdAt"]);
    }
    // Ben has it by now and keeps it, also while Ben is not served.
    world.takes_in("ben", &file, true, ENCRYPTED).await;
    assert!(world.hears_at(secret).await);
    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = 'ben'").await;
    world.takes_in("anna", &file, true, ENCRYPTED).await;
    assert_ne!(&world.archive(ENCRYPTED).await["pushAddresses"][0]["token"], secret);
}

#[tokio::test]
async fn no_address_comes_into_another_account() {
    let (world, [file, _]) = with_address().await;
    world.asks(As::Person("ben"), "POST", "/api/widgets/todo/push-address", Value::Null).await.ok();
    assert_eq!(world.takes_in("ben", &file, false, ENCRYPTED).await, [of_todo("is left out"), vec![]]);
    assert_eq!(world.gets(As::Person("ben"), "/api/push-addresses").await.ok(), json!({ "widgets": {} }));
}

#[tokio::test]
async fn an_archive_has_the_names_of_secrets_alone() {
    let world = World::new().await;
    assert_eq!(world.archive(ENCRYPTED).await["secrets"], json!({ "names": [] }));
    let names = json!([{ "name": "OTHER_KEY", "updatedAt": AT }, { "name": "WEATHER_KEY", "updatedAt": AT }]);
    world.asks(WORKSPACE, "PUT", "/api/workspace/secrets", json!({ "secrets": names, "publicKey": key("a"), "protected": true })).await.ok();
    assert_eq!(world.archive(ENCRYPTED).await["secrets"], json!({ "names": names }));
    let About { counts, told, is_content, .. } = world.about().await;
    assert_eq!((&counts[0], &told[0], is_content), (&("secrets", 2.into()), &("secrets", json!(["OTHER_KEY", "WEATHER_KEY"])), false));
}

#[tokio::test]
async fn projects_stay_with_the_workspace_that_has_them() {
    let (world, mut runner) = World::with_runner(&[]).await;
    world.has_project().await;
    let about = world.about().await;
    assert_eq!((about.stays, about.is_content), (vec![("projects", 1), ("projectSettings", 1)], true));
    let file = world.archive(PLAIN).await;
    assert_eq!(world.projects().await, [1, 1]);
    world.takes_in("anna", &file, true, PLAIN).await;
    assert_eq!(world.projects().await, [1, 1]);

    let mut version = async || loop {
        let task = runner.task().await;
        if task["type"] == "project-settings" {
            break (task["version"].as_u64().unwrap(), task["projects"].as_array().unwrap().len());
        }
    };
    let (before, _) = version().await;
    world.takes_in("anna", &file, false, PLAIN).await;
    assert_eq!((world.projects().await, world.about().await.stays), ([0, 0], vec![("projects", 0), ("projectSettings", 0)]));
    let mut again = world.hears(WORKSPACE, "/api/workspace/triggers").await;
    let task = again.task().await;
    assert_eq!((&task["type"], &task["version"], &task["projects"]), (&json!("project-settings"), &json!(before + 1), &json!([])));
}

#[test]
fn a_file_that_no_export_wrote_is_refused() {
    let address = |name: &str, token: &str| json!({ "widget": name, "token": token, "createdAt": AT });
    let why = |secrets: Value, addresses: Value| read(&json!({ "secrets": { "names": secrets }, "pushAddresses": addresses })).map(drop);
    let secret = |name: String| json!({ "name": name, "updatedAt": AT });
    let secrets = |many: usize| (0..many).map(|number| secret(format!("KEY_{number}"))).collect::<Value>();
    assert_eq!(why(secrets(50), json!([address("todo", SECRET)])), Ok(()));
    assert_eq!(why(secrets(51), json!([])).unwrap_err(), "secrets.names: more than 50");
    assert_eq!(why(json!([]), json!([address("todo", SECRET), address("todo", SECRET)])).unwrap_err(), "the push address of \"todo\" twice");
    let many = (0..=10_000).map(|number| address(&format!("t{number}"), SECRET)).collect();
    assert_eq!(why(json!([]), many).unwrap_err(), "pushAddresses: more than 10000");
    for (secrets, addresses, wrong) in [
        (json!([secret("small".into())]), json!([]), "secrets.names.0.name: "),
        (json!([{ "name": "KEY", "updatedAt": AT, "value": "x" }]), json!([]), "unknown field `value`"),
        (json!([]), json!([address("../x", SECRET)]), "pushAddresses.0.widget: "),
        (json!([]), json!([address("todo", "short")]), "pushAddresses.0.token: not a token"),
    ] {
        let why = why(secrets, addresses).unwrap_err();
        assert!(why.contains(wrong), "{why}");
    }
}
