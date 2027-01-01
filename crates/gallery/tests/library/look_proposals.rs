//! A look on its way to the product's gallery: its owner gives it to everyone, an administrator sends it, and the gallery
//! gets one file.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_stand_ins::GitHubStandIn;

use crate::hub::Hub;
use crate::looks::{Gallery, colours, in_gallery, own};

const REPOSITORY: &str = "https://github.com/owner/ideas";

struct World {
    hub: Hub,
    github: GitHubStandIn,
}

fn gives(version: u32) -> Value {
    json!({ "consent": "1", "version": version, "credit": " Anna Typed " })
}

impl World {
    /// Anna has a look on her board.
    async fn new(files: &[(&str, &str)]) -> Self {
        let github = GitHubStandIn::start(files).await;
        let world = Self { hub: Hub::proposing(&github).await, github };
        world.hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f3e9d7"))]).await;
        world
    }

    /// Anna shares her look with everybody here.
    async fn shares(&self, title: &str) -> String {
        let (status, shared) = self.hub.shares("anna", "kitchen", title).await;
        assert_eq!(status, 201, "{shared}");
        shared["id"].as_str().unwrap().to_owned()
    }

    async fn tries(&self, look: &str, gives: Value) -> (u16, Value) {
        self.hub.asks("anna", "POST", &format!("/api/gallery/looks/{look}/proposal"), gives).await
    }

    /// Anna gives it to everyone, and gets the id of the proposal.
    async fn proposes(&self, look: &str, version: u32) -> String {
        let (status, answer) = self.tries(look, gives(version)).await;
        assert_eq!((status, &answer["proposal"]["state"], &answer["proposal"]["of"]), (201, &json!("waiting"), &json!("look")), "{answer}");
        answer["proposal"]["id"].as_str().unwrap().to_owned()
    }

    async fn ruth(&self, id: &str, does: &str) -> (u16, Value) {
        self.hub.asks("ruth", "POST", &format!("/api/admin/proposals/{id}/{does}"), Value::Null).await
    }

    /// What Anna is told of the look that she shares.
    async fn mine(&self) -> Value {
        self.hub.looks("anna").await.into_iter().find(|look| !look["mine"].is_null()).unwrap()["mine"]["proposed"].clone()
    }

    async fn news(&self, who: &str) -> Vec<Value> {
        let all = self.hub.gets(who, "/api/notices").await["notices"].as_array().unwrap().clone();
        all.into_iter().filter(|notice| notice["key"].as_str().unwrap().contains("proposal")).collect()
    }
}

#[tokio::test]
async fn the_gallery_gets_one_file_which_the_hub_writes() {
    let world = World::new(&[("README.md", "# Ideas"), ("looks/other.json", "{}")]).await;
    let World { hub, github } = &world;
    let look = world.shares("Grandma's Kitchen").await;
    assert_eq!(world.mine().await, json!({ "proposal": null, "proposalCard": null }));
    let (mut annas, mut ruths) = (hub.page("anna").await, hub.page("ruth").await);
    let id = world.proposes(&look, 1).await;
    assert_eq!((annas.heard().await, ruths.heard().await), (vec!["gallery-looks".to_owned(), "notices".into()], vec!["library".to_owned(), "notices".into()]));
    assert!(github.changes().is_empty());
    let asks = &world.news("ruth").await[0];
    assert_eq!(
        (&asks["key"], &asks["of"], &asks["title"], &asks["handle"]),
        (&json!(format!("admin-proposal:{id}")), &json!("look"), &json!("Grandma's Kitchen"), &json!("anna"))
    );

    let opened = hub.gets("ruth", &format!("/api/admin/proposals/{id}")).await;
    let words = json!({ "title": "Grandma's Kitchen", "description": "Made for the kitchen." });
    let file = json!({ "version": 1, "licence": "Apache-2.0", "credit": "Anna Typed", "en": words, "de": words, "look": colours("#f3e9d7") });
    let text = opened["files"][0]["content"].as_str().unwrap();
    assert_eq!((&opened["files"][0]["path"], serde_json::from_str::<Value>(text).unwrap()), (&json!("grandmas-kitchen.json"), file));
    let drawn = &opened["look"];
    assert_eq!((&drawn["credit"], &drawn["en"], &drawn["look"]["wears"]["light"]["bg"], &drawn["after"]), (&json!("Anna Typed"), &words, &json!("#f3e9d7"), &Value::Null));
    assert!(drawn["contrast"]["light"].as_f64().unwrap() >= 7.0 && drawn["contrast"]["dark"].as_f64().unwrap() >= 7.0, "{drawn}");
    assert_eq!((&opened["example"], opened.get("preview")), (&Value::Null, None));

    let (status, sent) = world.ruth(&id, "send").await;
    assert_eq!((status, &sent["proposal"]["state"], &sent["proposal"]["link"]), (200, &json!("sent"), &json!(format!("{REPOSITORY}/pull/1"))), "{sent}");
    let (pull, hash) = (github.pulls().remove(0), opened["hash"].as_str().unwrap());
    assert_eq!((pull.branch.clone(), &*pull.title), (format!("look-grandmas-kitchen-v1-{}", &hash[..12]), "looks/grandmas-kitchen.json: version 1"));
    let branch = github.files(&pull.branch).unwrap();
    let there: Vec<_> = branch.keys().map(String::as_str).collect();
    assert_eq!(there, ["README.md", "looks/grandmas-kitchen.json", "looks/other.json"]);
    assert_eq!(branch["looks/grandmas-kitchen.json"], text);
    let message = github.message(&pull.branch).unwrap();
    assert_eq!(message, format!("looks/grandmas-kitchen.json: version 1\n\nProposed by anna on tilee.example.\nLicence: Apache-2.0. Consent: version 1.\nFile: sha256 {hash}\n"));
    let begins = format!(
        "A look proposed through a Tilee hub, sent by its administrator.\n\n- Look: `looks/grandmas-kitchen.json`, version 1\n- Licence: Apache-2.0\n\
         - Consent: version 1 of the hub's consent text\n- File: SHA-256 `{hash}`\n- Proposed by `anna` on `tilee.example`\n\n| | Light | Dark |\n| --- | --- | --- |\n\
         | bg | `#f3e9d7` | `#1c130d` |\n| surface | `#fffaf0` | `#271b13` |\n"
    );
    assert!(pull.text.starts_with(&begins), "{}", pull.text);
    for says in ["\nBesides its colours: base `day`.\n", "\nThe lowest contrast of any text is ", "`LOOKS=<that file> pnpm looks` draws a board in it.\n"] {
        assert!(pull.text.contains(says), "{says}\n{}", pull.text);
    }
    assert!(!pull.text.contains("Grandma's") && !pull.text.contains("Anna Typed"));

    assert_eq!(world.ruth(&id, "merge").await.1["proposal"]["state"], "merged");
    let news = &world.news("anna").await[0];
    assert_eq!((&news["key"], &news["of"], &news["state"]), (&json!(format!("proposal:{id}:merged")), &json!("look"), &json!("merged")));
}

#[tokio::test]
async fn a_look_keeps_its_name_once_the_gallery_took_it() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let look = world.shares("Kitchen").await;
    let first = world.proposes(&look, 1).await;
    // The next one takes the place of the one that waits, also under another name.
    assert_eq!(world.shares("Cellar").await, look);
    let second = world.proposes(&look, 2).await;
    let all = hub.gets("ruth", "/api/admin/proposals").await["proposals"].clone();
    assert_eq!((all.as_array().unwrap().len(), &all[0]["id"], &all[0]["name"], &all[0]["version"]), (1, &json!(second), &json!("cellar"), &json!(1)));
    assert_eq!(world.ruth(&first, "send").await.0, 404);
    world.ruth(&second, "send").await;
    github.merge(1);
    hub.clock.set(Some(hub.kit.clock.now() + Duration::from_mins(2)));
    world.mine().await;
    hub.kit.work.settled().await;
    let mine = world.mine().await;
    assert_eq!((&mine["proposal"]["state"], &mine["proposalCard"]["name"], &mine["proposalCard"]["version"]), (&json!("merged"), &json!("cellar"), &json!(2)));
    assert_eq!((&mine["proposalCard"]["credit"], &mine["proposalCard"]["nameFixed"]), (&json!("Anna Typed"), &json!(true)));

    hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f6eedf"))]).await;
    world.shares("Garden").await;
    let third = world.proposes(&look, 3).await;
    let sent = world.ruth(&third, "send").await.1["proposal"].clone();
    assert_eq!((&sent["name"], &sent["version"], &sent["replaces"], &sent["title"]), (&json!("cellar"), &json!(2), &json!(1), &json!("Garden")));
    assert!(github.pulls()[1].text.contains("- Look: `looks/cellar.json`, version 2, replacing version 1\n"));
}

#[tokio::test]
async fn a_name_that_something_else_has_gets_a_number() {
    let world = World::new(&[("looks/kitchen.json", r#"{ "version": 1 }"#)]).await;
    let World { hub, .. } = &world;
    let look = world.shares("Kitchen").await;
    // This hub does not know yet what the gallery has.
    let id = world.proposes(&look, 1).await;
    let (status, refused) = world.ruth(&id, "send").await;
    assert_eq!((status, &refused["failure"]["code"], &refused["proposal"]["galleryHas"]), (409, &json!("version"), &json!(1)));
    let failed = &world.news("anna").await[0];
    assert_eq!((&failed["kind"], &failed["of"], &failed["tile"]), (&json!("proposal-failed"), &json!("look"), &Value::Null));
    let id = world.proposes(&look, 1).await;
    let sent = world.ruth(&id, "send").await.1["proposal"].clone();
    assert_eq!((&sent["state"], &sent["name"], &sent["version"]), (&json!("sent"), &json!("kitchen-2"), &json!(1)));
    // Neither does Ben's get the name of Anna's.
    hub.has_looks("ben", &[("kitchen", &own("Kitchen", "#eeeeee"))]).await;
    let bens = hub.shares("ben", "kitchen", "Kitchen 2").await.1["id"].as_str().unwrap().to_owned();
    let (_, made) = hub.asks("ben", "POST", &format!("/api/gallery/looks/{bens}/proposal"), gives(1)).await;
    assert_eq!(made["proposal"]["name"], "kitchen-2-2");
}

#[tokio::test]
async fn a_person_takes_back_what_waits_and_reads_why_it_was_not_sent() {
    let world = World::new(&[]).await;
    let hub = &world.hub;
    let look = world.shares("Kitchen").await;
    let path = format!("/api/gallery/looks/{look}/proposal");
    world.proposes(&look, 1).await;
    assert_eq!(hub.refuses("ben", "DELETE", &path, Value::Null).await, "404 unknown_look");
    assert_eq!(hub.asks("anna", "DELETE", &path, Value::Null).await.0, 204);
    assert_eq!(world.mine().await["proposal"], Value::Null);
    assert_eq!(hub.refuses("anna", "DELETE", &path, Value::Null).await, "404 no_proposal");

    let id = world.proposes(&look, 1).await;
    hub.asks("ruth", "POST", &format!("/api/admin/proposals/{id}/decline"), json!({ "reason": "Too dark for me." })).await;
    let mine = world.mine().await;
    assert_eq!((&mine["proposal"]["state"], &mine["proposal"]["reason"]), (&json!("declined"), &json!("Too dark for me.")));
    // With the look goes what waits of it.
    let id = world.proposes(&look, 1).await;
    hub.does("anna", "DELETE", &format!("/api/gallery/looks/{look}"), Value::Null).await;
    assert_eq!(world.ruth(&id, "send").await.0, 404);
}

#[tokio::test]
async fn what_is_given_to_everyone_is_what_its_person_said_yes_to() {
    let world = World::new(&[]).await;
    let hub = &world.hub;
    let look = world.shares("Kitchen").await;
    let path = format!("/api/gallery/looks/{look}/proposal");
    let (_, outdated) = world.tries(&look, json!({ "consent": "0", "version": 1 })).await;
    assert_eq!((&outdated["error"]["code"], &outdated["consent"]["version"]), (&json!("consent_outdated"), &json!("1")));
    assert!(outdated["consent"]["text"].as_str().unwrap().ends_with("it can only be left out of later versions of the gallery."));
    assert_eq!(hub.refuses("anna", "POST", &path, gives(2)).await, "409 changed");
    for credit in ["anna@example.org", "https://anna.example.org", "An\u{202e}na"] {
        assert_eq!(hub.refuses("anna", "POST", &path, json!({ "consent": "1", "version": 1, "credit": credit })).await, "400 invalid_credit", "{credit}");
    }
    assert_eq!(hub.refuses("ben", "POST", &path, gives(1)).await, "404 unknown_look");
    assert_eq!(hub.refuses("rt_builder", "POST", &path, gives(1)).await, "403 token_not_allowed");
    hub.sql("UPDATE look_offers SET removed_at = '2026-12-24T00:00:00.000Z'").await;
    assert_eq!(hub.refuses("anna", "POST", &path, gives(1)).await, "409 entry_removed");
    hub.sql("UPDATE look_offers SET removed_at = NULL").await;
    // Nobody has to be credited.
    let (_, made) = world.tries(&look, json!({ "consent": "1", "version": 1, "credit": " " })).await;
    let id = made["proposal"]["id"].as_str().unwrap();
    assert_eq!(hub.gets("ruth", &format!("/api/admin/proposals/{id}")).await["look"]["credit"], Value::Null);
    // By the rules of the day on which it is sent it may be none any more.
    hub.sql("UPDATE gallery_proposals SET files = replace(files, 'day', 'calm')").await;
    let (status, refused) = world.ruth(id, "send").await;
    assert_eq!((status, &refused["proposal"]["state"], &refused["proposal"]["problems"][0]["reason"]), (200, &json!("refused"), &json!("look_json")), "{refused}");
}

#[tokio::test]
async fn the_gallery_gets_no_look_that_it_has() {
    let github = GitHubStandIn::start(&[]).await;
    let gallery = Gallery::new(&[in_gallery("kitchen", 1, "Kitchen", "#ffffff")]);
    let hub = Hub::proposing_from(&github, gallery.path()).await;
    let mut looks = own("Mine", "#f3e9d7");
    hub.has_looks("anna", &[("mine", &looks)]).await;
    let id = hub.shares("anna", "mine", "Kitchen").await.1["id"].as_str().unwrap().to_owned();
    let path = format!("/api/gallery/looks/{id}/proposal");
    let (_, made) = hub.asks("anna", "POST", &path, gives(1)).await;
    assert_eq!(made["proposal"]["name"], "kitchen-2");
    // It got the very same look meanwhile.
    hub.sql("INSERT INTO gallery_looks SELECT gallery, 'warm', source, 1, replace(look, '#ffffff', '#f3e9d7'), judged_at FROM gallery_looks").await;
    assert_eq!(hub.refuses("anna", "POST", &path, gives(1)).await, "409 look_known");
    // What was made of one of its looks says so.
    looks["from"] = json!({ "entry": "gl_product_warm", "version": 1, "sha256": "0".repeat(64) });
    looks["radius"] = 4.into();
    hub.has_looks("anna", &[("mine", &looks)]).await;
    hub.shares("anna", "mine", "Warmer").await;
    let id = hub.asks("anna", "POST", &path, gives(2)).await.1["proposal"]["id"].as_str().unwrap().to_owned();
    hub.asks("ruth", "POST", &format!("/api/admin/proposals/{id}/send"), Value::Null).await;
    let pull = github.pulls().remove(0);
    assert!(pull.text.contains("- It was made from another look, which its file names under `after`\n") && pull.text.contains("base `day`, radius `4`."), "{}", pull.text);
    let file: Value = serde_json::from_str(&github.files(&pull.branch).unwrap()["looks/warmer.json"]).unwrap();
    assert_eq!(file["after"], json!({ "title": "Kitchen", "credit": "Mira" }));
}

#[tokio::test]
async fn without_the_app_no_look_is_given_to_everyone() {
    let hub = Hub::new().await;
    hub.has_looks("anna", &[("kitchen", &own("My kitchen", "#f3e9d7"))]).await;
    let id = hub.shares("anna", "kitchen", "Kitchen").await.1["id"].as_str().unwrap().to_owned();
    assert_eq!(hub.refuses("anna", "POST", &format!("/api/gallery/looks/{id}/proposal"), gives(1)).await, "404 not_found");
}
