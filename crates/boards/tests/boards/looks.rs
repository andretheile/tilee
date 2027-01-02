//! Looks of a person's own: a file each, which goes wherever the board goes.

use serde_json::{Value, json};
use tilee_boards::{Edit, View};
use tilee_rules::names::TileName;
use tilee_rules::theme::{Looks, OwnLook, Theme};

use crate::hub::{Hub, code, hears, session};

const WORN: &str = r#"{ "version": 1, "style": "day", "look": "cookbook", "mode": "dark" }"#;

fn cookbook() -> Value {
    json!({
        "title": "Old cookbook", "de": { "title": "Altes Kochbuch" }, "base": "day",
        "light": { "bg": "#f3e9d7", "surface": "#fffaf0", "fg": "#2b1a10", "muted": "#5a4332", "border": "#dccdb3" },
        "dark": { "bg": "#1c130d", "surface": "#271b13", "fg": "#f6ead8", "muted": "#cbb69c", "border": "#46342a" },
    })
}

async fn writes(hub: &Hub, name: &str, text: Option<&str>) -> (u16, String) {
    let look = Edit::Look { name: name.try_into().unwrap(), text: text.map(str::to_owned), wear: None };
    match hub.boards.change(&session("cara"), look).await {
        Ok(changed) => (changed.answer().0.as_u16(), String::new()),
        Err(refusal) => (refusal.status().as_u16(), refusal.code().to_owned()),
    }
}

async fn board(hub: &Hub, who: &str) -> Value {
    hub.asks(who, "GET", "/api/board", "").await.1
}

async fn head(hub: &Hub) -> Value {
    hub.asks("cara", "GET", "/api/history", "").await.1["head"].clone()
}

#[tokio::test]
async fn a_look_is_worn_and_taken_off_and_nothing_else_of_the_board_changes() {
    let hub = Hub::with_people().await;
    let pinned = r#"{ "pinned": [], "title":"Mine",  "version": 1 }"#;
    for view in [View::Draft, View::Published] {
        hub.has("cara", view, &[("board.json", pinned)]);
    }
    assert!(board(&hub, "cara").await.get("looks").is_none());
    let unknown = hub.asks("cara", "PUT", "/api/theme", WORN).await;
    assert_eq!((code(&unknown), unknown.1["error"]["message"].as_str().unwrap()), ((400, "invalid_theme"), "look is \"cookbook\", and there is no looks/cookbook.json"));

    assert_eq!(writes(&hub, "cookbook", Some(&cookbook().to_string())).await.0, 202);
    let mut page = hub.answers("cara", "GET", "/api/events", "").await;
    assert_eq!(hub.asks("cara", "PUT", "/api/theme", WORN).await.0, 202);
    let worn = board(&hub, "cara").await;
    assert_eq!((&worn["theme"]["look"], &worn["theme"]["mode"], &worn["problems"]), (&json!("cookbook"), &json!("dark"), &json!([])));
    assert_eq!(worn["theme"]["wears"]["light"]["bg"], "#f3e9d7");
    let look = &worn["looks"][0];
    assert_eq!([&look["name"], &look["title"], &look["titles"]["de"], &look["base"]], [&json!("cookbook"), &json!("Old cookbook"), &json!("Altes Kochbuch"), &json!("day")]);
    assert_eq!(look["wears"], worn["theme"]["wears"]);
    // What is drawn of it is never in the file.
    let stored = |path: &str| std::fs::read_to_string(hub.data().join("users/cara/snapshots/published").join(path));
    assert!(!stored("theme.json").unwrap().contains("wears"));
    let with_it = head(&hub).await;

    let (status, said) = hub.asks("cara", "DELETE", "/api/looks/cookbook", "").await;
    assert_eq!((status, &said["outcome"]["edit"], &said["outcome"]["look"], &said["outcome"]["ok"]), (202, &json!("look"), &json!("cookbook"), &json!(true)));
    assert!(hears(&mut page, r#""edit":"look""#).await.contains("event: board"));
    let without = board(&hub, "cara").await;
    assert_eq!(
        without["theme"],
        json!({ "version": 1, "mode": "dark", "style": "day", "fontSize": "medium", "density": "comfortable", "background": { "kind": "none" }, "tileOpacity": 1.0 })
    );
    assert_eq!((&without["problems"], without.get("looks")), (&json!([]), None));
    assert!(stored("looks/cookbook.json").is_err());
    assert_eq!(stored("board.json").unwrap(), pinned);
    assert_eq!(code(&hub.asks("cara", "DELETE", "/api/looks/cookbook", "").await), (404, "unknown_look"));
    assert_eq!(code(&hub.asks("cara", "DELETE", "/api/looks/No%20name", "").await), (404, "unknown_look"));
    let messages: Vec<_> = hub.asks("cara", "GET", "/api/history", "").await.1["commits"].as_array().unwrap().iter().map(|commit| commit["message"].clone()).collect();
    assert_eq!(messages[..3], ["Remove looks/cookbook.json", "Change the look of the board", "Write looks/cookbook.json"]);

    // The history brings both back.
    hub.asks("cara", "POST", "/api/history/restore", json!({ "sha": with_it }).to_string()).await;
    let again = board(&hub, "cara").await;
    assert_eq!((&again["theme"], &again["looks"]), (&worn["theme"], &worn["looks"]));
}

#[tokio::test]
async fn a_look_that_cannot_be_worn_is_said_and_shows_its_base() {
    let hub = Hub::with_people().await;
    hub.has(
        "anna",
        View::Draft,
        &[
            ("theme.json", r#"{ "style": "lines", "look": "pale" }"#),
            ("looks/pale.json", r##"{ "title": "Pale", "base": "lines", "light": {} }"##),
            ("looks/good.json", &cookbook().to_string()),
        ],
    );
    let shown = board(&hub, "anna").await;
    assert_eq!((&shown["theme"]["style"], shown["theme"].get("look"), shown["theme"].get("wears")), (&json!("lines"), None, None));
    assert_eq!(shown["looks"].as_array().unwrap().iter().map(|look| &look["name"]).collect::<Vec<_>>(), ["good"]);
    let files: Vec<_> = shown["problems"].as_array().unwrap().iter().map(|problem| problem["file"].as_str().unwrap()).collect();
    assert!(files.contains(&"looks/pale.json") && files.last() == Some(&"theme.json"), "{files:?}");
}

#[tokio::test]
async fn a_board_has_no_more_than_twelve_looks() {
    let hub = Hub::with_people().await;
    let look = cookbook().to_string();
    let files = |count: usize| {
        let looks = (0..count).map(|n| (format!("looks/l{n}.json"), json!(look)));
        json!({ "commit": "abc123", "files": looks.collect::<serde_json::Map<_, _>>() }).to_string()
    };
    let put = async |count| hub.asks("bw_1", "PUT", "/api/workspace/snapshot/draft", files(count)).await;
    assert_eq!(put(12).await.0, 200);
    assert_eq!(code(&put(13).await), (413, "too_many_looks"));
    assert_eq!(board(&hub, "anna").await["looks"].as_array().unwrap().len(), 12);

    hub.boards.begin("cara").await;
    for n in 0..12 {
        assert_eq!(writes(&hub, &format!("l{n}"), Some(&look)).await.0, 202);
    }
    assert_eq!(writes(&hub, "one-more", Some(&look)).await, (413, "too_many_looks".into()));
    assert_eq!(writes(&hub, "l3", Some(&look.replace("cookbook", "book"))).await.0, 202, "in the place of itself");
}

/// A look that is taken from the gallery is worn at once, which is one step back in the history.
#[tokio::test]
async fn a_look_comes_and_is_worn_in_one_change() {
    let hub = Hub::with_people().await;
    let name = TileName::try_from("cookbook").unwrap();
    let own = OwnLook::read(&cookbook().to_string()).unwrap();
    let theme = Theme::from_page(&serde_json::from_str(WORN).unwrap(), &Looks::default().with(name.clone(), own)).unwrap();
    let look = Edit::Look { name, text: Some(cookbook().to_string()), wear: Some(theme.into()) };

    hub.boards.begin("cara").await;
    hub.boards.change(&session("cara"), look.clone()).await.unwrap();
    let worn = board(&hub, "cara").await;
    assert_eq!((&worn["theme"]["look"], &worn["theme"]["mode"], &worn["looks"][0]["name"]), (&json!("cookbook"), &json!("dark"), &json!("cookbook")));
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    let messages: Vec<_> = history["commits"].as_array().unwrap().iter().map(|commit| commit["message"].clone()).collect();
    assert_eq!(messages, ["Write looks/cookbook.json", "Initial board"]);

    let mut runner = hub.answers("bw_1", "GET", "/api/workspace/triggers", "").await;
    hears(&mut runner, ": connected").await;
    hub.boards.change(&session("anna"), look).await.unwrap();
    let asked: Value = serde_json::from_str(hears(&mut runner, "event: trigger").await.split_once("data: ").unwrap().1.trim()).unwrap();
    assert_eq!((&asked["look"]["text"], &asked["look"]["wear"]["look"]), (&json!(cookbook().to_string()), &json!("cookbook")));
}

/// A workspace takes the look away itself, and the hub says of which.
#[tokio::test]
async fn a_board_of_a_workspace_loses_a_look_there() {
    let hub = Hub::with_people().await;
    hub.has("anna", View::Draft, &[("looks/cookbook.json", &cookbook().to_string())]);
    assert_eq!(code(&hub.asks("anna", "DELETE", "/api/looks/cookbook", "").await), (409, "workspace_offline"));
    let mut runner = hub.answers("bw_1", "GET", "/api/workspace/triggers", "").await;
    hears(&mut runner, ": connected").await;
    let (status, said) = hub.asks("anna", "DELETE", "/api/looks/cookbook", "").await;
    let asked: Value = serde_json::from_str(hears(&mut runner, "event: trigger").await.split_once("data: ").unwrap().1.trim()).unwrap();
    assert_eq!((status, &asked), (202, &json!({ "id": said["trigger"], "type": "board-edit", "look": { "name": "cookbook", "text": null } })));
}

#[tokio::test]
async fn only_the_person_at_the_board_takes_a_look_away() {
    let hub = Hub::with_people().await;
    assert_eq!(hub.asks("", "DELETE", "/api/looks/cookbook", "").await.0, 401);
    for token in ["bw_1", "br_chat", "bc_1", "ba_1"] {
        assert_eq!(hub.asks(token, "DELETE", "/api/looks/cookbook", "").await.0, 403, "{token}");
    }
    let (hub, folder) = Hub::of_folder(&[("theme.json", WORN), ("looks/cookbook.json", &cookbook().to_string())]);
    assert_eq!(hub.asks("", "DELETE", "/api/looks/cookbook", "").await.0, 404);
    // Its board wears it all the same, and follows the file.
    assert_eq!(board(&hub, "").await["theme"]["wears"]["dark"]["bg"], "#1c130d");
    folder.has("looks/cookbook.json", &cookbook().to_string().replace("#1c130d", "#100c08"));
    assert_eq!(board(&hub, "").await["theme"]["wears"]["dark"]["bg"], "#100c08");
}

#[tokio::test]
async fn a_workspace_hears_what_a_look_would_show_before_the_board_has_it() {
    let hub = Hub::with_people().await;
    let mut look = cookbook();
    look["accent"] = json!({ "light": "#e4572e", "dark": "#ffd9cc" });
    let judged = async |text: String| hub.asks("bw_1", "POST", "/api/workspace/look", text).await;
    let (status, said) = judged(look.to_string()).await;
    assert_eq!((status, &said["look"]["title"], &said["look"]["base"]), (200, &json!("Old cookbook"), &json!("day")));
    let moved: Vec<_> = said["moved"].as_array().unwrap().iter().map(|moved| [&moved["field"], &moved["from"], &moved["to"]].map(|part| part.as_str().unwrap())).collect();
    assert_eq!(moved, [["light.muted", "#5a4332", "#553e2e"], ["accent.light", "#e4572e", "#7f2100"], ["dark.muted", "#cbb69c", "#cdb89d"]]);
    look["light"]["surface"] = json!("#3a2a1a");
    let (status, said) = judged(look.to_string()).await;
    assert_eq!((status, said.get("look")), (200, None));
    assert!(said["problems"][0].as_str().unwrap().starts_with("light.surface (#3a2a1a) is too dark: "), "{said}");
    assert!(judged("{".into()).await.1["problems"][0].as_str().unwrap().starts_with("is not valid JSON: "));
    // The one that the builder's manual shows needs no help.
    let manual = include_str!("../../../../workspace-template/manual/look.md");
    let example = manual.split("```json").nth(1).and_then(|rest| rest.split("```").next()).unwrap();
    assert_eq!(judged(example.into()).await.1["moved"], json!([]));
    // Only a workspace asks.
    assert_eq!(hub.asks("cara", "POST", "/api/workspace/look", look.to_string()).await.0, 403);
}

/// Boards from before the standard look was this one get it once. Whatever a person chooses afterwards stays.
#[tokio::test]
async fn every_board_from_before_gets_the_standard_look_once() {
    let hub = Hub::with_people().await;
    let adjusted = json!({
        "version": 1, "style": "lines", "look": "cookbook", "mode": "dark", "fontSize": "large", "density": "compact",
        "background": { "kind": "gradient", "preset": "mist" }, "tileOpacity": 1.0, "accent": "#4f7cff",
    });
    for who in ["anna", "cara"] {
        for view in [View::Draft, View::Published] {
            hub.has(who, view, &[("theme.json", &adjusted.to_string()), ("looks/cookbook.json", &cookbook().to_string().replace(r#""day""#, r#""lines""#))]);
        }
    }
    hub.sql("INSERT INTO looks_before (user_id) VALUES ('anna'), ('ben'), ('cara')").await;
    let hub = hub.again();
    hub.kit.work.settled().await;
    assert_eq!(hub.log(), ["info  boards.standard-look account=@cara"]);

    let standard = json!({ "version": 1, "style": "tilee", "mode": "dark", "fontSize": "large", "density": "compact", "background": { "kind": "none" }, "tileOpacity": 1.0 });
    let has = async |hub: &Hub, who: &str| {
        let board = board(hub, who).await;
        let mut before = board["lookBefore"].clone();
        before.as_object_mut().map(|before| before.remove("wears"));
        (board["theme"].clone(), before, board["looks"][0]["name"].clone())
    };
    assert_eq!(has(&hub, "cara").await, (standard.clone(), adjusted.clone(), json!("cookbook")));
    let history = hub.asks("cara", "GET", "/api/history", "").await.1;
    assert_eq!([&history["commits"][0]["message"], &history["commits"][0]["author"]], [&json!("The board gets the new standard look"), &json!("Tilee")]);

    // A workspace is asked as soon as it is there, again when it could not, and never once it did.
    assert_eq!(has(&hub, "anna").await.1, Value::Null);
    let asked = async |ok: bool| {
        let mut runner = hub.answers("bw_1", "GET", "/api/workspace/triggers", "").await;
        let trigger: Value =
            serde_json::from_str(hears(&mut runner, "event: trigger").await.split_once("event: trigger").unwrap().1.split_once("data: ").unwrap().1.trim()).unwrap();
        assert_eq!((&trigger["type"], &trigger["theme"]), (&json!("board-edit"), &standard));
        let result = format!("/api/workspace/triggers/{}/result", trigger["id"].as_str().unwrap());
        assert_eq!(hub.asks("bw_1", "POST", &result, json!({ "ok": ok, "message": "Not now." }).to_string()).await.0, 200);
        hub.kit.work.settled().await;
    };
    asked(false).await;
    assert_eq!(hub.log(), [r#"warn  boards.standard-look-failed account=@anna error="Not now.""#]);
    asked(true).await;
    assert_eq!(hub.log(), ["info  boards.standard-look account=@anna"]);
    assert_eq!(has(&hub, "anna").await.1, adjusted);

    hub.asks("cara", "PUT", "/api/theme", adjusted.to_string()).await;
    let hub = hub.again();
    let _runner = hub.answers("bw_1", "GET", "/api/workspace/triggers", "").await;
    hub.kit.work.settled().await;
    assert_eq!(hub.log(), [""; 0]);
    assert_eq!(has(&hub, "cara").await.0["style"], "lines");
    // Ben's workspace never sent a board, so nobody knows yet what it has.
    let waiting =
        hub.kit.look_at_all(|everyone| Ok(everyone.db().query_row("SELECT group_concat(user_id) FROM looks_before WHERE waits = 1", [], |row| row.get::<_, String>(0))?));
    assert_eq!(waiting.await.unwrap(), "ben");
}

#[tokio::test]
async fn a_board_that_has_the_standard_look_stays_as_it_is() {
    let hub = Hub::with_people().await;
    let adjusted = r##"{ "version": 1, "style": "tilee", "accent": "#4f7cff" }"##;
    hub.has("cara", View::Draft, &[("theme.json", adjusted)]);
    hub.has("cara", View::Published, &[("theme.json", adjusted)]);
    hub.sql("INSERT INTO looks_before (user_id) VALUES ('cara')").await;
    let hub = hub.again();
    hub.kit.work.settled().await;
    let board = board(&hub, "cara").await;
    assert_eq!((&board["theme"]["accent"], board.get("lookBefore")), (&json!("#4f7cff"), None));
    let rows = hub.kit.look_at_all(|everyone| Ok(everyone.db().query_row("SELECT count(*) FROM looks_before", [], |row| row.get::<_, u32>(0))?));
    assert_eq!(rows.await.unwrap(), 0);
}
