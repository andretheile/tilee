use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use tilee_workbench::NewConnector;

use crate::world::{As, PASSWORD, Said, World, key, ok, sealed};

const ANNA: As = As::Person("anna");
const BEN: As = As::Person("ben");
const WORKSPACE: As = As::Workspace("anna");
pub const SCRIPT: &str = "#!/usr/bin/env node\nconsole.log(process.env.BOARD_REACH_PLUG);\n";

/// The `widget.json` of a tile that reads a plug at home.
pub fn plug() -> Value {
    json!({ "title": "Plug", "runsAt": "home", "reaches": [{ "name": "plug", "label": "Where the plug is" }], "refresh": { "command": "./refresh.mjs", "every": "5m" } })
}

fn files(manifest: &Value, script: &str) -> Value {
    let file = |path: &str, exec: bool, content: &str| json!({ "path": path, "exec": exec, "content": STANDARD.encode(content) });
    json!({ "commit": "abc1234", "files": [file("widget.json", false, &manifest.to_string()), file("refresh.mjs", true, script)] })
}

impl World {
    pub async fn sends_files(&self, manifest: &Value, script: &str) -> String {
        let sent = self.asks(WORKSPACE, "PUT", "/api/workspace/tile-runs/plug", files(manifest, script)).await.ok();
        sent["digest"].as_str().unwrap().to_owned()
    }

    /// The connector's path and its token.
    pub async fn makes_connector(&self) -> (String, String) {
        let made = self.asks(ANNA, "POST", "/api/connectors", json!({ "name": "home", "password": PASSWORD })).await.ok();
        (format!("/api/connectors/{}", made["id"].as_str().unwrap()), made["token"].as_str().unwrap().to_owned())
    }

    pub async fn says_yes(&self, connector: &str, digest: &str, reaches: Value) -> Said {
        self.asks(ANNA, "POST", &format!("{connector}/tiles/plug/approval"), json!({ "digest": digest, "reaches": reaches })).await
    }

    /// All that it takes until the plug runs at Anna's home: the connector's path, its token and the files' digest.
    pub async fn runs_plug(&self) -> (String, String, String) {
        self.has_tiles("anna", &[("plug", plug())]).await;
        let digest = self.sends_files(&plug(), SCRIPT).await;
        let (connector, token) = self.makes_connector().await;
        self.says_yes(&connector, &digest, json!({ "plug": "192.168.178.59" })).await.ok();
        (connector, token, digest)
    }

    /// What Anna sees of her one connector.
    async fn sees(&self) -> Value {
        self.gets(ANNA, "/api/connectors").await.ok()["connectors"][0].clone()
    }

    /// What the connector is to run.
    async fn runs(&self, token: &str) -> Value {
        self.gets(As::Token(token), "/api/connector/tiles").await.ok()["tiles"].clone()
    }
}

#[tokio::test]
async fn a_connector_is_made_with_the_password_and_its_token_is_shown_once() {
    let world = World::new().await;
    let make = |body| world.asks(ANNA, "POST", "/api/connectors", body);
    assert_eq!(make(json!({ "name": "home" })).await.code(), (400, "password_required"));
    assert_eq!(make(json!({ "name": "home", "password": "wrong" })).await.code(), (401, "bad_credentials"));
    for name in [json!("Home!"), json!(7), Value::Null] {
        assert_eq!(make(json!({ "name": name, "password": PASSWORD })).await.code(), (400, "invalid_name"));
    }
    let mut page = world.page("anna").await;
    let made = make(json!({ "name": "home", "password": PASSWORD })).await;
    assert_eq!((made.status, &made.body["name"], &made.body["hubUrl"]), (201, &json!("home"), &json!("https://tilee.example.org")));
    assert_eq!(world.told(&mut page).await, ["connectors", "notices"]);
    let token = made.body["token"].as_str().unwrap();
    assert!(token.starts_with("bc_") && token.len() == 46);
    assert_eq!(make(json!({ "name": "cabin", "password": PASSWORD })).await.code(), (409, "connector_limit"));

    let list = world.gets(ANNA, "/api/connectors").await.ok();
    assert!(!list.to_string().contains(token));
    let one = json!({
        "id": made.body["id"], "name": "home", "createdAt": made.body["createdAt"], "hasToken": true, "firstUsedAt": null, "online": false, "since": null, "lastSeen": null,
        "tiles": [], "secrets": [], "wanted": [], "publicKey": null,
    });
    assert_eq!(list, json!({ "connectors": [one], "max": 1, "maxTiles": 4, "unavailable": null }));
    assert_eq!(world.gets(BEN, "/api/connectors").await.ok()["connectors"], json!([]));
}

#[tokio::test]
async fn a_token_ends_with_a_new_one_with_the_connector_and_while_the_account_is_suspended() {
    let world = World::new().await;
    let (connector, token) = world.makes_connector().await;
    let uses = async |token: &str| world.gets(As::Token(token), "/api/connector/tiles").await.status;
    assert_eq!(uses(&token).await, 200);
    assert_eq!(world.asks(BEN, "POST", &format!("{connector}/token"), json!({ "password": PASSWORD })).await.code(), (404, "unknown_connector"));
    assert_eq!(world.asks(ANNA, "POST", &format!("{connector}/token"), Value::Null).await.code(), (400, "password_required"));
    let mut stream = world.hears(As::Token(&token), "/api/connector/triggers").await;
    let renewed = world.asks(ANNA, "POST", &format!("{connector}/token"), json!({ "password": PASSWORD })).await.ok();
    let renewed = renewed["token"].as_str().unwrap();
    assert_eq!(stream.next().await, None, "whoever is there with the earlier token goes");
    assert_eq!((uses(&token).await, uses(renewed).await), (401, 200));

    world.does("UPDATE users SET suspended_at = '2026-12-24T08:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(uses(renewed).await, 401);
    world.does("UPDATE users SET suspended_at = NULL WHERE id = 'anna'").await;
    assert_eq!(uses(renewed).await, 200);

    // As a new password does it. The connector stays.
    world.does("UPDATE connectors SET hash = NULL").await;
    assert_eq!((uses(renewed).await, &world.sees().await["hasToken"]), (401, &json!(false)));
    assert_eq!(world.asks(ANNA, "DELETE", &connector, json!({ "password": PASSWORD })).await.ok(), ok());
    assert_eq!(world.gets(ANNA, "/api/connectors").await.ok()["connectors"], json!([]));
}

#[tokio::test]
async fn an_account_makes_ten_tokens_a_day() {
    let world = World::new().await;
    let (connector, _) = world.makes_connector().await;
    let path = format!("{connector}/token");
    let renew = || world.asks(ANNA, "POST", &path, json!({ "password": PASSWORD }));
    for _ in 0..9 {
        renew().await.ok();
    }
    assert_eq!(renew().await.code(), (429, "too_many_connector_tokens"));
    world.kit.clock.move_by(24 * 60 * 60 * 1000);
    renew().await.ok();
}

#[tokio::test]
async fn it_is_one_persons_own_and_needs_a_workspace() {
    let world = World::new().await;
    let body = json!({ "name": "home", "password": PASSWORD });
    assert_eq!(world.asks(As::Person("club"), "POST", "/api/connectors", body.clone()).await.code(), (403, "connector_not_for_page_account"));
    assert_eq!(world.gets(As::Person("club"), "/api/connectors").await.code(), (403, "connector_not_for_page_account"));
    world.does("UPDATE users SET workspace_mode = 'hub' WHERE id = 'ben'").await;
    assert_eq!(world.asks(BEN, "POST", "/api/connectors", body).await.code(), (409, "hub_board"));
    assert_eq!(world.gets(BEN, "/api/connectors").await.ok()["unavailable"], "hub_board");
}

#[tokio::test]
async fn its_token_opens_its_own_routes_alone_and_its_first_use_is_told_once() {
    let world = World::new().await;
    let news = Arc::new(Mutex::new(Vec::new()));
    let hears = Arc::clone(&news);
    world.kit.on(move |NewConnector { account, name }: &NewConnector| hears.lock().unwrap().push(format!("{account}: {name}")));
    let (_, token) = world.makes_connector().await;
    for path in ["/api/connectors", "/api/workspace/tile-runs"] {
        assert_eq!(world.gets(As::Token(&token), path).await.code(), (403, "token_not_allowed"));
    }
    assert!(news.lock().unwrap().is_empty());
    for _ in 0..2 {
        world.gets(As::Token(&token), "/api/connector/tiles").await.ok();
    }
    assert_eq!(*news.lock().unwrap(), ["anna: home"]);
    assert!(world.sees().await["firstUsedAt"].is_string());
    for who in [WORKSPACE, ANNA] {
        assert_eq!(world.gets(who, "/api/connector/tiles").await.code(), (403, "token_required"));
    }
}

#[tokio::test]
async fn a_tile_runs_there_once_its_files_came_and_the_person_said_yes() {
    let world = World::new().await;
    world.has_tiles("anna", &[("plug", plug())]).await;
    let (connector, token) = world.makes_connector().await;
    let state = async || world.sees().await["tiles"].clone();
    assert_eq!(state().await, json!([{ "widget": "plug", "title": "Plug", "state": "no_files" }]));
    assert_eq!(world.says_yes(&connector, &"0".repeat(64), json!({})).await.code(), (409, "no_files"));

    let digest = world.sends_files(&plug(), SCRIPT).await;
    assert_eq!(world.gets(WORKSPACE, "/api/workspace/tile-runs").await.ok(), json!({ "tiles": { "plug": digest } }));
    assert_eq!((&state().await[0]["state"], world.runs(&token).await), (&json!("waits"), json!([])));
    let look = world.gets(ANNA, &format!("{connector}/tiles/plug")).await.ok();
    assert_eq!(
        look,
        json!({
            "widget": "plug", "title": "Plug", "state": "waits", "digest": digest, "commit": "abc1234",
            "files": [
                { "path": "refresh.mjs", "bytes": SCRIPT.len(), "exec": true, "text": SCRIPT },
                { "path": "widget.json", "bytes": plug().to_string().len(), "exec": false, "text": plug().to_string() },
            ],
            "refresh": { "command": "./refresh.mjs", "every": "5m", "secrets": [] }, "reaches": [{ "name": "plug", "label": "Where the plug is" }], "approved": null,
        })
    );

    assert_eq!(world.says_yes(&connector, &digest, json!({ "plug": " 192.168.178.59 " })).await.ok(), json!({ "ok": true, "state": "approved" }));
    assert_eq!(world.runs(&token).await, json!([{ "widget": "plug", "digest": digest, "reaches": { "plug": "192.168.178.59" } }]));
    // The person says another address, of the same files.
    world.says_yes(&connector, &digest, json!({ "plug": "192.168.178.60" })).await.ok();
    let approved = &world.gets(ANNA, &format!("{connector}/tiles/plug")).await.ok()["approved"];
    assert_eq!((&approved["digest"], &approved["reaches"]), (&json!(digest), &json!({ "plug": "192.168.178.60" })));

    // Taken back, it runs nowhere.
    assert_eq!(world.asks(ANNA, "DELETE", &format!("{connector}/tiles/plug/approval"), Value::Null).await.ok(), ok());
    assert_eq!((&state().await[0]["state"], world.runs(&token).await), (&json!("waits"), json!([])));
}

#[tokio::test]
async fn a_yes_is_for_the_files_there_are_and_one_home_address_for_each_of_their_places() {
    let world = World::new().await;
    world.has_tiles("anna", &[("plug", plug())]).await;
    let digest = world.sends_files(&plug(), SCRIPT).await;
    let (connector, token) = world.makes_connector().await;
    let says = |digest: &str, reaches| {
        let (world, connector, digest) = (&world, &connector, digest.to_owned());
        async move { world.says_yes(connector, &digest, reaches).await }
    };
    assert_eq!(says("short", json!({})).await.code(), (400, "invalid_body"));
    assert_eq!(says(&"f".repeat(64), json!({ "plug": "192.168.1.2" })).await.code(), (409, "digest_changed"));
    for reaches in [json!({}), Value::Null, json!([]), json!({ "plug": "192.168.1.2", "lamp": "192.168.1.3" })] {
        assert_eq!(says(&digest, reaches).await.code(), (400, "invalid_reaches"));
    }
    for address in [json!("8.8.8.8"), json!(["192.168.1.2"])] {
        let refused = says(&digest, json!({ "plug": address })).await;
        assert_eq!((refused.code(), &refused.body["error"]["place"]), ((400, "invalid_home_address"), &json!("plug")));
        assert!(refused.body["error"]["message"].as_str().unwrap().starts_with("plug: an address of the home network"));
    }
    let path = format!("{connector}/tiles/plug/approval");
    let yes = json!({ "digest": digest, "reaches": { "plug": "192.168.1.2" } });
    assert_eq!(world.asks(BEN, "POST", &path, yes.clone()).await.code(), (404, "unknown_connector"));
    assert_eq!(world.asks(As::Token(&token), "POST", &path, yes).await.code(), (403, "token_not_allowed"));
    assert_eq!(world.gets(ANNA, &format!("{connector}/tiles/notes")).await.code(), (404, "unknown_tile"));
    assert_eq!(world.runs(&token).await, json!([]));
}

#[tokio::test]
async fn the_person_sees_the_script_of_the_files_and_not_of_the_published_tile() {
    let world = World::new().await;
    world.has_tiles("anna", &[("plug", plug())]).await;
    let mut sent = plug();
    sent["reaches"] = json!([{ "name": "router", "label": "The router" }]);
    sent["refresh"] = json!({ "command": "./refresh.mjs", "every": "1m", "secrets": ["BANK_PASSWORD"] });
    let digest = world.sends_files(&sent, SCRIPT).await;
    let (connector, token) = world.makes_connector().await;
    let look = async || world.gets(ANNA, &format!("{connector}/tiles/plug")).await.ok();
    let seen = look().await;
    assert_eq!((&seen["refresh"]["every"], &seen["refresh"]["secrets"], &seen["reaches"][0]["name"]), (&json!("1m"), &json!(["BANK_PASSWORD"]), &json!("router")));
    assert_eq!(world.says_yes(&connector, &digest, json!({ "plug": "192.168.1.2" })).await.code(), (400, "invalid_reaches"));
    world.says_yes(&connector, &digest, json!({ "router": "192.168.1.1" })).await.ok();
    assert_eq!(world.runs(&token).await[0]["reaches"], json!({ "router": "192.168.1.1" }));

    // Files whose script does not run at this connector show none, and take no yes.
    let mut elsewhere = plug();
    elsewhere["runsAt"] = json!("cabin");
    let mut nowhere = plug();
    nowhere["refresh"]["database"] = json!(true);
    for manifest in [elsewhere, nowhere, json!({ "title": "Plug", "refresh": { "command": "./refresh.mjs", "every": "1m" } })] {
        let digest = world.sends_files(&manifest, SCRIPT).await;
        let seen = look().await;
        assert_eq!((&seen["digest"], &seen["refresh"], &seen["reaches"]), (&json!(digest), &Value::Null, &json!([])));
        assert_eq!(world.says_yes(&connector, &digest, json!({})).await.code(), (409, "connector_refused"));
    }
}

#[tokio::test]
async fn the_connector_gets_the_files_said_yes_to_and_is_told_when_that_changes() {
    let world = World::new().await;
    let (connector, token, digest) = world.runs_plug().await;
    let files = async |digest: &str| world.gets(As::Token(&token), &format!("/api/connector/tiles/plug/files?digest={digest}")).await;
    let given = files(&digest).await.ok();
    assert_eq!((&given["widget"], &given["digest"]), (&json!("plug"), &json!(digest)));
    assert_eq!(given["files"][0], json!({ "path": "refresh.mjs", "exec": true, "content": STANDARD.encode(SCRIPT) }));
    assert_eq!(files(&"0".repeat(64)).await.code(), (404, "unknown_files"));

    let mut stream = world.hears(As::Token(&token), "/api/connector/triggers").await;
    let mut page = world.page("anna").await;
    // The same files again are no news.
    world.sends_files(&plug(), SCRIPT).await;
    assert_eq!(world.told(&mut page).await, Vec::<String>::new());
    let changed = world.sends_files(&plug(), "echo other").await;
    assert_eq!(stream.task().await["type"], "tiles");
    assert_eq!(world.told(&mut page).await, ["connectors", "notices", "board"]);
    assert_eq!((world.runs(&token).await, files(&digest).await.code()), (json!([]), (404, "unknown_files")));
    assert_eq!(world.sees().await["tiles"][0]["state"], "changed");
    // The files of the yes are still there: going back to them runs them without another one.
    assert_eq!(world.sends_files(&plug(), SCRIPT).await, digest);
    assert_eq!(stream.task().await["type"], "tiles");
    assert_eq!(world.runs(&token).await[0]["digest"], json!(digest));
    // A yes to others is the only one that counts.
    world.sends_files(&plug(), "echo other").await;
    world.says_yes(&connector, &changed, json!({ "plug": "10.0.0.1" })).await.ok();
    world.sends_files(&plug(), SCRIPT).await;
    assert_eq!(world.sees().await["tiles"][0]["state"], "changed");

    assert_eq!(world.asks(WORKSPACE, "DELETE", "/api/workspace/tile-runs/plug", Value::Null).await.ok(), ok());
    assert_eq!(world.sees().await["tiles"][0]["state"], "no_files");
}

#[tokio::test]
async fn it_reads_and_writes_the_tiles_it_runs_and_no_others() {
    let world = World::new().await;
    let (connector, token, _) = world.runs_plug().await;
    world.has_tiles("anna", &[("notes", json!({ "title": "Notes" })), ("plug", plug())]).await;
    let connects = As::Token(&token);
    let writes = |tile: &str| {
        let (world, path) = (&world, format!("/api/data/{tile}"));
        async move { (world.asks(connects, "PUT", &path, json!({ "watts": 7 })).await, world.gets(connects, &path).await) }
    };
    let (written, read) = writes("plug").await;
    assert_eq!((written.status, &read.ok()["data"]), (200, &json!({ "watts": 7 })));
    let (written, read) = writes("notes").await;
    assert_eq!((written.code(), read.code()), ((403, "not_this_connector"), (403, "not_this_connector")));
    world.asks(ANNA, "DELETE", &format!("{connector}/tiles/plug/approval"), Value::Null).await.ok();
    let (written, read) = writes("plug").await;
    assert_eq!((written.code(), read.code()), ((403, "not_this_connector"), (403, "not_this_connector")));
    // Nobody else is asked for a yes.
    assert_eq!(world.asks(WORKSPACE, "PUT", "/api/data/plug", json!({ "watts": 8 })).await.status, 200);
}

#[tokio::test]
async fn it_hears_when_another_tile_is_published_that_it_may_run_or_one_is_no_more() {
    let world = World::new().await;
    let (_, token, _) = world.runs_plug().await;
    let (mut stream, mut page) = (world.hears(As::Token(&token), "/api/connector/triggers").await, world.page("anna").await);
    world.has_tiles("anna", &[("notes", json!({ "title": "Notes" })), ("plug", plug())]).await;
    assert_eq!(world.told(&mut stream).await, [""; 0]);
    world.told(&mut page).await;
    world.sends_board("anna", "draft", &[]).await;
    assert_eq!(world.told(&mut stream).await, [""; 0]);
    world.sends_board("anna", "published", &[("notes", json!({ "title": "Notes" }))]).await;
    assert_eq!(stream.task().await["type"], "tiles");
    assert_eq!(world.runs(&token).await, json!([]));
    let told = world.told(&mut page).await;
    assert!(told.ends_with(&["connectors".to_owned(), "notices".to_owned()]), "{told:?}");
}

#[tokio::test]
async fn files_that_nothing_names_any_more_go_from_the_disk() {
    let world = World::new().await;
    let (_, _, digest) = world.runs_plug().await;
    let folder = world.kit.settings.data_dir.join("users/anna/tile-runs");
    let there = || {
        let mut names: Vec<_> = std::fs::read_dir(&folder).unwrap().map(|file| file.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    };
    std::fs::write(folder.join("forgotten.json"), "{}").unwrap();
    std::fs::write(folder.join("young.json"), "{}").unwrap();
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(120);
    for name in ["forgotten.json", &format!("{digest}.json")] {
        std::fs::File::options().write(true).open(folder.join(name)).unwrap().set_modified(long_ago).unwrap();
    }
    let other = world.sends_files(&plug(), "echo other").await;
    world.kit.work.settled().await;
    let mut left = vec![format!("{digest}.json"), format!("{other}.json"), "young.json".to_owned()];
    left.sort();
    assert_eq!(there(), left);
}

#[tokio::test]
async fn four_tiles_run_at_one_connector_and_the_others_say_why_not() {
    let world = World::new().await;
    let mut refused = plug();
    refused["refresh"]["database"] = json!(true);
    // One that is refused anyway takes nobody's place.
    let tiles = [("a0", refused), ("a1", plug()), ("a2", plug()), ("a3", plug()), ("a4", plug()), ("plug", plug()), ("notes", json!({ "title": "Notes" }))];
    world.has_tiles("anna", &tiles).await;
    world.makes_connector().await;
    let seen = world.sees().await["tiles"].clone();
    let states: Vec<_> = seen.as_array().unwrap().iter().map(|tile| (tile["widget"].as_str().unwrap(), tile["state"].as_str().unwrap())).collect();
    assert_eq!(states, [("a0", "refused"), ("a1", "no_files"), ("a2", "no_files"), ("a3", "no_files"), ("a4", "no_files"), ("plug", "refused")]);
    assert_eq!(seen[0]["reason"]["messageSaid"], json!({ "code": "problem.runs_at_database" }));
    let said = json!({ "code": "problem.connector_too_many", "values": { "connector": "home", "n": 4 } });
    assert_eq!(seen[5]["reason"], json!({ "message": "the connector \"home\" runs at most 4 tiles, so this one runs nowhere", "messageSaid": said }));
}

#[tokio::test]
async fn files_are_taken_of_a_tile_that_names_a_connector_and_as_many_as_there_is_room_for() {
    let world = World::new().await;
    let send = |tile: &str, body| {
        let (world, path) = (&world, format!("/api/workspace/tile-runs/{tile}"));
        async move { world.asks(WORKSPACE, "PUT", &path, body).await }
    };
    world.has_tiles("anna", &[("plug", json!({ "title": "Plug", "refresh": { "command": "./refresh.mjs", "every": "5m" } }))]).await;
    assert_eq!(send("plug", files(&plug(), SCRIPT)).await.code(), (409, "not_marked"));
    world.has_tiles("anna", &[("plug", plug())]).await;
    assert_eq!(send("Plug!", files(&plug(), SCRIPT)).await.code(), (400, "invalid_widget_name"));
    let file = |path: &str| json!({ "path": path, "exec": false, "content": "" });
    for (bad, message) in [
        (json!({ "files": [file("widget.json"), file("index.html")] }), "files[1].path: index.html is the page, which does not run at a connector"),
        (json!({ "files": [file("widget.json"), file("../x")] }), "files[1].path: no name that starts with a dot"),
        (json!({ "files": [file("widget.json"), file("a"), file("A")] }), "files[2].path: A is there twice"),
        (json!({ "files": [file("refresh.mjs")] }), "the files hold the tile's widget.json"),
        (json!({ "commit": "main", "files": [file("widget.json")] }), "commit must be a commit sha"),
        (json!({ "files": [{ "path": "widget.json", "exec": false, "content": "no base64!" }] }), "files[0].content: content must be base64"),
    ] {
        let refused = send("plug", bad).await;
        assert_eq!((refused.code(), refused.body["error"]["message"].as_str().unwrap()), ((400, "invalid_body"), message));
    }
    let many: Vec<_> = (0..501).map(|n| file(&format!("f{n}"))).collect();
    assert_eq!(send("plug", json!({ "files": many })).await.code(), (413, "too_large"));
    world.has_used("anna", 1024 * 1024 - 1000);
    assert_eq!(send("plug", files(&plug(), SCRIPT)).await.code(), (413, "workspace_uploads_full"));
    assert_eq!(world.gets(WORKSPACE, "/api/workspace/tile-runs").await.ok(), json!({ "tiles": {} }));
}

#[tokio::test]
async fn its_tiles_are_named_in_the_persons_language() {
    let world = World::new().await;
    let mut manifest = plug();
    manifest["de"] = json!({ "title": "Steckdose" });
    world.has_tiles("anna", &[("plug", manifest)]).await;
    let (connector, _) = world.makes_connector().await;
    world.does("UPDATE users SET language = 'de'").await;
    assert_eq!(world.sees().await["tiles"][0]["title"], "Steckdose");
    assert_eq!(world.gets(ANNA, &format!("{connector}/tiles/plug")).await.ok()["title"], "Steckdose");
}

#[tokio::test]
async fn a_secret_goes_to_the_connector_that_is_there_and_nobody_else_sees_its_value() {
    let world = World::new().await;
    let mut manifest = plug();
    manifest["refresh"]["secrets"] = json!(["PLUG_TOKEN", "WEATHER_KEY"]);
    world
        .sends_board("anna", "draft", &[("plug", manifest), ("at-work", json!({ "title": "Work", "refresh": { "command": "x", "every": "1h", "secrets": ["OTHER_KEY"] } }))])
        .await;
    let (connector, token) = world.makes_connector().await;
    let connects = As::Token(&token);
    let path = format!("{connector}/secrets/PLUG_TOKEN");
    // As a browser exports its key.
    let mut exported = key("x");
    (exported["ext"], exported["key_ops"]) = (json!(true), json!([]));
    let value = json!({ "ephemeralKey": exported, "iv": "i".repeat(16), "ciphertext": "c".repeat(40) });
    assert_eq!(world.asks(ANNA, "PUT", &path, value.clone()).await.code(), (409, "connector_offline"));
    assert_eq!(world.asks(ANNA, "DELETE", &path, Value::Null).await.code(), (409, "connector_offline"));

    let report = |names: &[&str], key: Value| json!({ "secrets": names.iter().map(|name| json!({ "name": name, "updatedAt": "2026-12-24T08:00:00.000Z" })).collect::<Vec<_>>(), "publicKey": key });
    let mut page = world.page("anna").await;
    let mut stream = world.hears(connects, "/api/connector/triggers").await;
    assert_eq!(world.asks(connects, "PUT", "/api/connector/secrets", report(&["WEATHER_KEY"], key("a"))).await.ok(), ok());
    assert_eq!(world.told(&mut page).await, ["connectors", "connectors"], "it came, and it said what it has");
    world.asks(connects, "PUT", "/api/connector/secrets", report(&["WEATHER_KEY"], key("a"))).await.ok();
    assert_eq!(world.told(&mut page).await, Vec::<String>::new());
    let seen = world.sees().await;
    assert_eq!((&seen["online"], &seen["publicKey"]), (&json!(true), &key("a")));
    assert_eq!(seen["secrets"], json!([{ "name": "WEATHER_KEY", "updatedAt": "2026-12-24T08:00:00.000Z", "usedBy": ["plug"] }]));
    assert_eq!(seen["wanted"], json!([{ "name": "PLUG_TOKEN", "widgets": ["plug"] }]));

    let sent = world.asks(ANNA, "PUT", &path, value).await;
    let task = stream.task().await;
    assert_eq!((sent.status, &sent.body["trigger"]), (202, &task["id"]));
    assert_eq!(task, json!({ "id": task["id"], "type": "secret-set", "name": "PLUG_TOKEN", "ephemeralKey": key("x"), "iv": "i".repeat(16), "ciphertext": "c".repeat(40) }));
    let result = format!("/api/connector/triggers/{}/result", task["id"].as_str().unwrap());
    let said = json!({ "ok": true, "message": "Kept.\u{202e}", "messageSaid": { "code": "secret.kept" } });
    assert_eq!(world.asks(connects, "POST", &result, said.clone()).await.ok(), ok());
    let outcome =
        json!({ "id": task["id"], "type": "secret-set", "name": "PLUG_TOKEN", "ok": true, "message": "Kept. ", "messageSaid": { "code": "secret.kept" }, "connector": seen["id"] });
    assert_eq!(page.next().await.unwrap(), ("trigger".to_owned(), outcome));
    assert_eq!(world.asks(connects, "POST", &result, said).await.code(), (404, "unknown_trigger"));

    // Nobody answers in time.
    world.asks(ANNA, "DELETE", &path, Value::Null).await.ok();
    assert_eq!(stream.task().await["type"], "secret-delete");
    let (_, late) = page.next().await.unwrap();
    assert_eq!((&late["ok"], &late["messageSaid"]["code"]), (&json!(false), &json!("trigger.timeout")));

    // Gone, it has no key any more, and what it has is still known.
    drop(stream);
    assert_eq!(page.next().await.unwrap().0, "connectors");
    let seen = world.sees().await;
    assert_eq!((&seen["online"], &seen["publicKey"], &seen["secrets"][0]["name"]), (&json!(false), &Value::Null, &json!("WEATHER_KEY")));
}

#[tokio::test]
async fn a_secret_has_a_name_a_size_and_a_limited_number() {
    let world = World::new().await;
    let (connector, token) = world.makes_connector().await;
    let connects = As::Token(&token);
    let _stream = world.hears(connects, "/api/connector/triggers").await;
    let names: Vec<_> = (0..50).map(|n| json!({ "name": format!("KEY_{n}"), "updatedAt": "2026-12-24T08:00:00.000Z" })).collect();
    let report = |secrets| world.asks(connects, "PUT", "/api/connector/secrets", json!({ "secrets": secrets, "publicKey": key("a") }));
    for bad in [
        json!([{ "name": "PATH", "updatedAt": "2026-12-24T08:00:00.000Z" }]),
        json!([names[0], names[0]]),
        json!([{ "name": "KEY", "updatedAt": "2026-12-24T08:00:00.000Z", "value": "in the open" }]),
        json!([{ "name": "KEY", "updatedAt": "yesterday" }]),
    ] {
        let refused = report(bad).await;
        assert_eq!(refused.code(), (400, "invalid_body"));
        assert!(!refused.body.to_string().contains("in the open"));
    }
    report(json!(names)).await.ok();
    let set = |name: &str, letters: usize| {
        let (world, path) = (&world, format!("{connector}/secrets/{name}"));
        async move { world.asks(ANNA, "PUT", &path, sealed(letters)).await }
    };
    assert_eq!(set("NEW_KEY", 40).await.code(), (409, "too_many_secrets"));
    assert_eq!(set("KEY_7", 40).await.status, 202);
    assert_eq!(set("KEY_7", 11_000).await.code(), (413, "secret_too_large"));
    assert_eq!(set("KEY_7", 200_000).await.code(), (413, "secret_too_large"));
    let refused = set("PATH", 40).await;
    assert_eq!(
        (refused.code(), refused.body["error"]["message"].as_str().unwrap()),
        ((400, "invalid_name"), "PATH cannot be the name of a secret: it would change how the workspace's tools run")
    );
    assert_eq!(
        set("lower", 40).await.body["error"]["message"],
        "a secret name is 2 to 64 capital letters, digits and underscores, starting with a letter, such as WEATHER_API_KEY"
    );
}

#[tokio::test]
async fn one_that_comes_again_takes_the_place_of_its_earlier_connection() {
    let world = World::new().await;
    let (_, token) = world.makes_connector().await;
    let mut page = world.page("anna").await;
    let mut first = world.hears(As::Token(&token), "/api/connector/triggers").await;
    assert_eq!(world.told(&mut page).await, ["connectors"]);
    let second = world.hears(As::Token(&token), "/api/connector/triggers").await;
    assert_eq!(first.next().await, None);
    drop(first);
    assert_eq!((world.told(&mut page).await, &world.sees().await["online"]), (Vec::<String>::new(), &json!(true)));
    drop(second);
    assert_eq!((world.told(&mut page).await, &world.sees().await["online"]), (vec!["connectors".to_owned()], &json!(false)));
}
