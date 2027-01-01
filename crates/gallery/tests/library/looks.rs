//! Looks for a board: those of a gallery and those that people share here, and how somebody comes to one.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;

use serde_json::{Value, json};
use tempfile::TempDir;

use crate::hub::{Hub, product};

/// Ben's board wears the look that he takes.
const THEME: &str = r#"{ "version": 1, "style": "day", "mode": "dark", "look": "whatever the page has" }"#;

pub fn colours(paper: &str) -> Value {
    json!({
        "base": "day",
        "light": { "bg": paper, "surface": "#fffaf0", "fg": "#2b1a10", "muted": "#5a4332", "border": "#dccdb3" },
        "dark": { "bg": "#1c130d", "surface": "#271b13", "fg": "#f6ead8", "muted": "#cbb69c", "border": "#46342a" },
    })
}

/// A look as a gallery has it.
pub fn in_gallery(name: &str, version: u32, title: &str, paper: &str) -> Value {
    json!({
        "name": name, "version": version, "licence": "Apache-2.0", "credit": "Mira",
        "en": { "title": title, "description": "Warm paper." }, "de": { "title": format!("{title} (de)"), "description": "Warmes Papier." }, "look": colours(paper),
    })
}

/// A look as its person has it.
pub fn own(title: &str, paper: &str) -> Value {
    let mut look = colours(paper);
    look["title"] = title.into();
    look
}

/// The gallery of a product that has the starters of ours, these looks and no ideas.
pub struct Gallery(TempDir);

impl Gallery {
    pub fn new(looks: &[Value]) -> Self {
        let gallery = Self(TempDir::new().unwrap());
        for from_us in ["starters", "ideas.json"] {
            symlink(product().join(from_us), gallery.0.path().join(from_us)).unwrap();
        }
        fs::create_dir(gallery.0.path().join("shared")).unwrap();
        gallery.has(looks);
        gallery
    }

    fn has(&self, looks: &[Value]) {
        fs::write(self.0.path().join("shared/looks.json"), json!({ "format": 1, "looks": looks }).to_string()).unwrap();
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    async fn hub(&self) -> Hub {
        Hub::with(self.path()).await
    }
}

impl Hub {
    pub async fn has_looks(&self, person: &str, looks: &[(&str, &Value)]) {
        let mut files: serde_json::Map<_, _> = looks.iter().map(|(name, look)| (format!("looks/{name}.json"), json!(look.to_string()))).collect();
        files.insert("board.json".into(), json!(r#"{ "version": 1, "pinned": [] }"#));
        self.does(&format!("bw_{person}"), "PUT", "/api/workspace/snapshot/draft", json!({ "commit": "abc1234", "files": files })).await;
    }

    pub async fn looks(&self, who: &str) -> Vec<Value> {
        self.gets(who, "/api/gallery/looks").await["looks"].as_array().unwrap().clone()
    }

    pub async fn shares(&self, who: &str, look: &str, title: &str) -> (u16, Value) {
        let words = json!({ "title": title, "description": "Made for the kitchen." });
        self.asks(who, "POST", "/api/gallery/looks", json!({ "look": look, "consent": "1", "en": words, "de": words })).await
    }

    /// The refusal of the same, in short.
    async fn does_not_share(&self, who: &str, look: &str, title: &str) -> String {
        let (status, answer) = self.shares(who, look, title).await;
        format!("{status} {}", answer["error"]["code"].as_str().unwrap_or_default())
    }
}

fn take(version: u32) -> Value {
    json!({ "version": version, "theme": serde_json::from_str::<Value>(THEME).unwrap() })
}

fn titles(looks: &[Value]) -> Vec<&str> {
    looks.iter().map(|look| look["title"].as_str().unwrap()).collect()
}

const COOKBOOK: &str = "/api/gallery/looks/gl_product_cookbook";

#[tokio::test]
async fn a_look_of_the_gallery_is_taken_and_worn() {
    let gallery = Gallery::new(&[in_gallery("cookbook", 2, "Cookbook", "#f3e9d7"), in_gallery("harbour", 1, "Harbour", "#cfe6e6")]);
    let hub = gallery.hub().await;
    hub.keeps_board_of("ben").await;
    let all = hub.looks("ben").await;
    assert_eq!(titles(&all), ["Cookbook", "Harbour"]);
    let look = &all[0];
    assert_eq!((&look["id"], &look["version"], &look["by"], &look["taken"]), (&json!("gl_product_cookbook"), &json!(2), &json!("Mira"), &json!(0)));
    assert_eq!((&look["gallery"], &look["onBoard"], &look["mine"]), (&json!({ "id": "product", "host": null }), &json!([]), &Value::Null));
    assert_eq!((&look["look"]["base"], &look["look"]["wears"]["light"]["bg"]), (&json!("day"), &json!("#f3e9d7")));
    assert_eq!(hub.gets("ben", "/api/gallery/looks?lang=de").await["looks"][0]["title"], "Cookbook (de)");

    let (status, took) = hub.asks("ben", "POST", &format!("{COOKBOOK}/take"), take(2)).await;
    assert_eq!((status, &took["look"], &took["outcome"]["ok"]), (202, &json!("cookbook"), &json!(true)), "{took}");
    let board = hub.gets("ben", "/api/board").await;
    assert_eq!((&board["theme"]["look"], &board["theme"]["mode"], &board["theme"]["wears"]["light"]["bg"]), (&json!("cookbook"), &json!("dark"), &json!("#f3e9d7")));
    let own = &board["looks"][0];
    assert_eq!(
        (&own["title"], &own["titles"]["de"], &own["from"]),
        (&json!("Cookbook"), &json!("Cookbook (de)"), &json!({ "entry": "gl_product_cookbook", "version": 2, "changed": false }))
    );

    // Without a theme it is only among the person's own, under a name that is free.
    let (_, took) = hub.asks("ben", "POST", &format!("{COOKBOOK}/take"), json!({ "version": 2 })).await;
    assert_eq!(took["look"], "cookbook-2");
    assert_eq!(hub.gets("ben", "/api/board").await["theme"]["look"], "cookbook");
    let shown = &hub.looks("ben").await[0];
    assert_eq!(shown["taken"], 2);
    let there = |name: &str| json!({ "name": name, "version": 2, "changed": false });
    assert_eq!(shown["onBoard"], json!([there("cookbook"), there("cookbook-2")]));

    assert_eq!(hub.refuses("ben", "POST", &format!("{COOKBOOK}/take"), take(1)).await, "409 changed");
    assert_eq!(hub.refuses("ben", "POST", "/api/gallery/looks/gl_product_none/take", take(1)).await, "404 unknown_look");
    assert_eq!(hub.refuses("ben", "POST", "/api/gallery/looks/st_todo/take", take(1)).await, "404 unknown_look");
    assert_eq!(hub.refuses("ben", "POST", &format!("{COOKBOOK}/take"), json!({ "version": 2, "theme": { "style": "lines" } })).await, "400 invalid_theme");
    assert_eq!(hub.refuses("rt_builder", "POST", &format!("{COOKBOOK}/take"), take(2)).await, "403 token_not_allowed");
}

#[tokio::test]
async fn a_newer_version_replaces_a_look_once_its_person_wants_that() {
    let gallery = Gallery::new(&[in_gallery("cookbook", 1, "Cookbook", "#f3e9d7")]);
    let hub = gallery.hub().await;
    let mut runner = hub.runner("ben").await;
    hub.asks("ben", "POST", &format!("{COOKBOOK}/take"), take(1)).await;
    let asked = runner.asked("board-edit").await["look"].clone();
    assert_eq!((&asked["name"], &asked["wear"]["look"], &asked["wear"]["mode"]), (&json!("cookbook"), &json!("cookbook"), &json!("dark")));
    let taken: Value = serde_json::from_str(asked["text"].as_str().unwrap()).unwrap();
    assert_eq!((&taken["from"]["entry"], &taken["from"]["version"], &taken["light"]["bg"]), (&json!("gl_product_cookbook"), &json!(1), &json!("#f3e9d7")));
    drop(runner);
    hub.has_looks("ben", &[("cookbook", &taken)]).await;

    gallery.has(&[in_gallery("cookbook", 2, "Cookbook", "#f6eedf")]);
    let hub = hub.again(gallery.path()).await;
    let looks = hub.looks("ben").await;
    assert_eq!((&looks[0]["version"], &looks[0]["onBoard"][0]["version"], &looks[0]["onBoard"][0]["changed"]), (&json!(2), &json!(1), &json!(false)));
    let mut runner = hub.runner("ben").await;
    let path = format!("{COOKBOOK}/take");
    let (status, took) = hub.asks("ben", "POST", &path, json!({ "version": 2, "replaces": "cookbook" })).await;
    assert_eq!((status, &took["look"], took.get("outcome")), (202, &json!("cookbook"), None));
    let asked = runner.asked("board-edit").await["look"].clone();
    assert!(asked.get("wear").is_none() && asked["text"].as_str().unwrap().contains("#f6eedf"), "{asked}");

    // They made it their own since.
    let mut changed = taken.clone();
    changed["light"]["bg"] = "#ffffff".into();
    hub.has_looks("ben", &[("cookbook", &changed), ("mine", &own("Mine", "#eeeeee"))]).await;
    assert_eq!(hub.looks("ben").await[0]["onBoard"][0]["changed"], true);
    assert_eq!(hub.refuses("ben", "POST", &path, json!({ "version": 2, "replaces": "cookbook" })).await, "409 look_changed");
    assert_eq!(hub.asks("ben", "POST", &path, json!({ "version": 2, "replaces": "cookbook", "overwrite": true })).await.0, 202);
    assert_eq!(hub.refuses("ben", "POST", &path, json!({ "version": 2, "replaces": "mine", "overwrite": true })).await, "404 unknown_look");
}

#[tokio::test]
async fn whoever_wears_a_look_keeps_it_when_it_is_hidden() {
    let gallery = Gallery::new(&[in_gallery("cookbook", 1, "Cookbook", "#f3e9d7"), in_gallery("harbour", 1, "Harbour", "#cfe6e6")]);
    let hub = gallery.hub().await;
    hub.keeps_board_of("ben").await;
    hub.asks("ben", "POST", &format!("{COOKBOOK}/take"), take(1)).await;
    hub.sql("UPDATE gallery_look_marks SET hidden_at = '2026-12-24T12:00:00.000Z' WHERE name = 'cookbook'").await;
    assert_eq!(titles(&hub.looks("anna").await), ["Harbour"]);
    assert_eq!(hub.refuses("anna", "POST", &format!("{COOKBOOK}/take"), take(1)).await, "404 unknown_look");
    assert_eq!(hub.gets("ben", "/api/board").await["theme"]["wears"]["light"]["bg"], "#f3e9d7");
    // With its whole gallery everything of it goes.
    hub.sql("INSERT INTO gallery_marks (gallery, name, hidden_at) VALUES ('product', '', '2026-12-24T12:00:00.000Z')").await;
    assert_eq!(hub.looks("anna").await, [Value::Null; 0]);
}

#[tokio::test]
async fn a_board_takes_no_more_than_twelve_looks() {
    let gallery = Gallery::new(&[in_gallery("cookbook", 1, "Cookbook", "#f3e9d7")]);
    let hub = gallery.hub().await;
    let mine = own("Mine", "#eeeeee");
    let names: Vec<_> = (0..12).map(|n| format!("l{n}")).collect();
    hub.has_looks("ben", &names.iter().map(|name| (name.as_str(), &mine)).collect::<Vec<_>>()).await;
    assert_eq!(hub.refuses("ben", "POST", &format!("{COOKBOOK}/take"), take(1)).await, "409 too_many_looks");
}

#[tokio::test]
async fn a_person_shares_a_look_and_takes_it_back() {
    let hub = Hub::new().await;
    hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f3e9d7"))]).await;
    let mut bens = hub.page("ben").await;
    let (status, shared) = hub.shares("anna", "kitchen", " Kitchen ").await;
    assert_eq!(status, 201, "{shared}");
    assert!(bens.heard().await.contains(&"gallery-looks".to_owned()));
    let id = shared["id"].as_str().unwrap().to_owned();
    let shown = &hub.looks("ben").await[0];
    assert_eq!((&shown["id"], &shown["by"], &shown["title"], &shown["gallery"], &shown["mine"]), (&json!(id), &json!("Anna"), &json!("Kitchen"), &Value::Null, &Value::Null));
    let hers = hub.looks("anna").await[0]["mine"].clone();
    assert_eq!(
        (&hers["name"], &hers["isCurrent"], &hers["isRemoved"], &hers["de"]["title"], &hers["proposed"]),
        (&json!("kitchen"), &json!(true), &json!(false), &json!("Kitchen"), &Value::Null)
    );

    hub.keeps_board_of("ben").await;
    let path = format!("/api/gallery/looks/{id}");
    assert_eq!(hub.asks("ben", "POST", &format!("{path}/take"), take(1)).await.0, 202);
    assert_eq!(hub.gets("ben", "/api/board").await["looks"][0]["from"]["entry"], *id);
    // Whoever shares it does not count.
    let mut runner = hub.runner("anna").await;
    assert_eq!(hub.asks("anna", "POST", &format!("{path}/take"), take(1)).await.0, 202);
    runner.asked("board-edit").await;
    assert_eq!(hub.looks("ben").await[0]["taken"], 1);

    // The next version stands in the place of this one.
    hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f6eedf"))]).await;
    assert_eq!(hub.looks("anna").await[0]["mine"]["isCurrent"], false);
    assert_eq!(hub.shares("anna", "kitchen", "Kitchen").await.1["id"], *id);
    let shown = &hub.looks("ben").await[0];
    assert_eq!((&shown["version"], &shown["onBoard"][0]["version"], &shown["look"]["wears"]["light"]["bg"]), (&json!(2), &json!(1), &json!("#f6eedf")));

    assert_eq!(hub.refuses("ben", "DELETE", &path, Value::Null).await, "404 unknown_look");
    assert_eq!(hub.does("anna", "DELETE", &path, Value::Null).await, json!({ "ok": true }));
    assert_eq!(hub.looks("ben").await, [Value::Null; 0]);
    assert_eq!(hub.gets("ben", "/api/board").await["theme"]["wears"]["light"]["bg"], "#f3e9d7");
    // Shared again, it is the one that Ben took, in its next version.
    assert_eq!(hub.shares("anna", "kitchen", "Kitchen").await.1["id"], *id);
    let shown = &hub.looks("ben").await[0];
    assert_eq!((&shown["version"], &shown["taken"], &shown["onBoard"][0]["version"]), (&json!(3), &json!(1), &json!(1)));
}

#[tokio::test]
async fn a_look_that_was_taken_is_shared_only_once_it_is_another_one() {
    let gallery = Gallery::new(&[in_gallery("cookbook", 1, "Cookbook", "#f3e9d7")]);
    let hub = gallery.hub().await;
    let mut runner = hub.runner("anna").await;
    hub.asks("anna", "POST", &format!("{COOKBOOK}/take"), json!({ "version": 1 })).await;
    let taken: Value = serde_json::from_str(runner.asked("board-edit").await["look"]["text"].as_str().unwrap()).unwrap();
    // A title alone makes no other look, and neither does it to leave out where it is from.
    let mut renamed = taken.clone();
    renamed["title"] = "Mine".into();
    let mut nobodys = taken.clone();
    nobodys.as_object_mut().unwrap().remove("from");
    let mut changed = taken.clone();
    changed["light"]["bg"] = "#ffffff".into();
    hub.has_looks("anna", &[("renamed", &renamed), ("nobodys", &nobodys), ("changed", &changed)]).await;
    assert_eq!(hub.does_not_share("anna", "renamed", "Mine").await, "409 look_taken");
    assert_eq!(hub.does_not_share("anna", "nobodys", "Mine").await, "409 look_known");
    // CSS is for her own board: neither does it go along, nor is the look shared without it.
    changed["css"] = json!({ "page": ".board-bar { rotate: 3deg }" });
    hub.has_looks("anna", &[("changed", &changed)]).await;
    assert_eq!(hub.does_not_share("anna", "changed", "White cookbook").await, "409 look_has_css");
    changed.as_object_mut().unwrap().remove("css");
    hub.has_looks("anna", &[("changed", &changed)]).await;
    let id = hub.shares("anna", "changed", "White cookbook").await.1["id"].clone();
    assert_eq!(hub.looks("ben").await[0]["after"], json!({ "title": "Cookbook", "credit": "Mira" }));

    // What Ben makes of hers names the look of the gallery too, and never hers.
    let mut bens = own("Whiter", "#ffffff");
    bens["radius"] = 4.into();
    bens["from"] = json!({ "entry": id, "version": 1, "sha256": taken["from"]["sha256"] });
    hub.has_looks("ben", &[("whiter", &bens)]).await;
    assert_eq!(hub.shares("ben", "whiter", "Whiter").await.0, 201);
    let bens = hub.looks("ben").await.into_iter().find(|look| look["title"] == "Whiter").unwrap();
    assert_eq!(bens["after"], json!({ "title": "Cookbook", "credit": "Mira" }));
}

#[tokio::test]
async fn what_is_shared_is_looked_through_and_only_a_person_shares_it() {
    let hub = Hub::new().await;
    hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f3e9d7"))]).await;
    let (status, refused) = hub.shares("anna", "kitchen", "Ask cook@example.org").await;
    assert_eq!((status, &refused["error"]["code"]), (422, &json!("not_offerable")));
    assert_eq!(refused["problems"][0]["messageSaid"]["code"], "gallery.problem.look_email", "{refused}");
    // A name that nobody would see, all of it or a part.
    for title in ["a\u{202e}b", "\u{3164}\u{3164}", "\u{2800}", "a\u{e0041}b"] {
        assert_eq!(hub.does_not_share("anna", "kitchen", title).await, "422 not_offerable", "{title:?}");
    }
    assert_eq!(hub.does_not_share("anna", "none", "None").await, "404 unknown_look");
    let words = json!({ "title": "Kitchen", "description": "Warm." });
    let (_, outdated) = hub.asks("anna", "POST", "/api/gallery/looks", json!({ "look": "kitchen", "consent": "0", "en": words })).await;
    assert_eq!((&outdated["error"]["code"], &outdated["consent"]["version"]), (&json!("consent_outdated"), &json!("1")));
    for who in ["rt_builder", "rt_assistant", "bw_anna"] {
        assert_eq!(hub.does_not_share(who, "kitchen", "Kitchen").await, "403 token_not_allowed", "{who}");
    }

    let id = hub.shares("anna", "kitchen", "Kitchen").await.1["id"].clone();
    hub.sql("UPDATE look_offers SET removed_at = '2026-12-24T12:00:00.000Z'").await;
    assert_eq!(hub.looks("ben").await, [Value::Null; 0]);
    assert_eq!(hub.looks("anna").await[0]["mine"]["isRemoved"], true);
    assert_eq!(hub.does_not_share("anna", "kitchen", "Kitchen").await, "409 entry_removed");
    hub.does("anna", "DELETE", &format!("/api/gallery/looks/{}", id.as_str().unwrap()), Value::Null).await;
    // What an administrator took down does not go on.
    let (_, anew) = hub.shares("anna", "kitchen", "Kitchen").await;
    assert_ne!(anew["id"], id);
    assert_eq!(hub.looks("ben").await[0]["version"], 1);
    for title in ["1", "2", "3", "4", "5", "6", "7", "8"] {
        assert_eq!(hub.shares("anna", "kitchen", title).await.0, 201);
    }
    assert_eq!(hub.does_not_share("anna", "kitchen", "10").await, "429 too_many_offers");
}
