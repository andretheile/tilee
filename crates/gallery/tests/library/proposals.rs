//! A tile on its way to the product's gallery: its owner proposes it, an administrator sends it, and the gallery takes it
//! or not.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_gallery::forget;
use tilee_rules::hash::sha256;
use tilee_stand_ins::{Asked, GitHubStandIn, Reply};

use crate::hub::{Copy, Hub, TILES};

const MANIFEST: &str = r#"{ "version": 1, "title": "Runs", "description": "Counts the runs", "size": { "w": 3, "h": 2 }, "dataVersion": 1 }"#;
const PAGE: &str = "<!doctype html><p id=\"v\"></p><script>board.onData((data) => { document.getElementById('v').textContent = String(data && data.runs); });</script>";
const REPOSITORY: &str = "https://github.com/owner/ideas";
const DAY: Duration = Duration::from_hours(24);

fn copy() -> Copy {
    Copy::of("Runs").with("index.html", PAGE).with("widget.json", MANIFEST)
}

/// What Anna types, with words that the gallery's maintainers read in its files and nowhere else.
fn typed(name: &str, version: u32) -> Value {
    json!({
        "consent": "6", "name": name, "version": version, "entryVersion": 1, "credit": " Anna Typed ", "tags": ["sport"],
        "en": { "title": " Typed title ", "description": "A typed description" }, "de": { "title": "Getippt", "description": "Eine Beschreibung" }
    })
}

fn with(mut typed: Value, field: &str, value: Value) -> Value {
    typed[field] = value;
    typed
}

fn is(method: &'static str, ends: &'static str) -> impl Fn(&Asked) -> bool {
    move |asked| asked.method == method && asked.path.split('?').next().unwrap().ends_with(ends)
}

fn reply(status: u16, body: &str) -> Reply {
    Reply::Answer { status, headers: Vec::new(), body: body.into() }
}

struct World {
    hub: Hub,
    github: GitHubStandIn,
}

impl World {
    async fn new(files: &[(&str, &str)]) -> Self {
        let github = GitHubStandIn::start(files).await;
        Self { hub: Hub::proposing(&github).await, github }
    }

    async fn tries(&self, entry: &str, typed: Value) -> (u16, Value) {
        let made = self.hub.asks("anna", "POST", &format!("/api/library/{entry}/contribution"), typed.clone()).await;
        assert_eq!(made.0, 201, "{}", made.1);
        self.hub.asks("anna", "POST", &format!("/api/library/{entry}/proposal"), with(typed, "hash", made.1["hash"].clone())).await
    }

    /// Anna proposes what she offers, and gets the id of the proposal.
    async fn proposes(&self, entry: &str, typed: Value) -> String {
        let (status, answer) = self.tries(entry, typed).await;
        assert_eq!((status, &answer["proposal"]["state"]), (201, &json!("waiting")), "{answer}");
        answer["proposal"]["id"].as_str().unwrap().to_owned()
    }

    async fn proposed(&self, tile: &str) -> (String, String) {
        let entry = self.hub.offers("anna", tile, &copy()).await;
        let id = self.proposes(&entry, typed(tile, 1)).await;
        (entry, id)
    }

    /// Ruth does something about a proposal.
    async fn ruth(&self, id: &str, does: &str) -> (u16, Value) {
        self.hub.asks("ruth", "POST", &format!("/api/admin/proposals/{id}/{does}"), Value::Null).await
    }

    async fn sends(&self, id: &str) -> Value {
        let (status, answer) = self.ruth(id, "send").await;
        assert_eq!(status, 200, "{answer}");
        answer["proposal"].clone()
    }

    async fn all(&self) -> Vec<Value> {
        self.hub.gets("ruth", "/api/admin/proposals").await["proposals"].as_array().unwrap().clone()
    }

    /// What Anna is told of an entry of hers: what became of the proposal, and the card of the next one.
    async fn mine(&self, entry: &str) -> (Value, Value) {
        let entry = self.hub.gets("anna", &format!("/api/library/{entry}")).await;
        (entry["proposal"].clone(), entry["proposalCard"].clone())
    }

    async fn notices(&self, who: &str) -> Vec<Value> {
        let all = self.hub.gets(who, "/api/notices").await["notices"].as_array().unwrap().clone();
        all.into_iter().filter(|notice| notice["key"].as_str().unwrap().contains("proposal") || notice["kind"] == "admin-gallery-account").collect()
    }

    /// Somebody looks a while later, and the gallery was asked for it.
    async fn later(&self, after: Duration) {
        self.hub.clock.set(Some(self.hub.kit.clock.now() + after));
        self.all().await;
        self.hub.kit.work.settled().await;
    }
}

fn keys(notices: &[Value]) -> Vec<&str> {
    notices.iter().map(|notice| notice["key"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn what_the_person_saw_is_what_the_gallery_gets_and_only_once_it_is_sent() {
    let world = World::new(&[("README.md", "# Ideas")]).await;
    let World { hub, github } = &world;
    let entry = hub.offers("anna", "runs", &copy().with("playbook.md", "# Runs\n\nAsk how far.\n")).await;
    assert_eq!((hub.kit.offered().contains("galleryProposals"), &hub.gets("anna", "/api/board").await["galleryProposals"]), (true, &json!(true)));
    assert_eq!(world.mine(&entry).await, (Value::Null, Value::Null));
    assert_eq!(hub.gets("anna", &format!("/api/library/{entry}/contribution")).await, json!({ "project": null }));
    let (_, folder) = hub.asks("anna", "POST", &format!("/api/library/{entry}/contribution"), typed("harbour-runs", 1)).await;
    let files: Vec<_> = folder["files"].as_array().unwrap().iter().map(|file| (file["path"].as_str().unwrap(), file["content"].as_str().unwrap())).collect();
    assert_eq!(files.iter().map(|file| file.0).collect::<Vec<_>>(), ["idea.json", "index.html", "widget.json", "example.json", "playbook.md"]);
    assert_eq!((files[1].1, files[2].1, &folder["name"], &folder["project"]), (PAGE, MANIFEST, &json!("harbour-runs"), &Value::Null));
    let card = json!({
        "version": 1, "size": { "w": 3, "h": 2 }, "tags": ["sport"], "credit": "Anna Typed", "licence": "Apache-2.0",
        "en": { "title": "Typed title", "description": "A typed description" }, "de": { "title": "Getippt", "description": "Eine Beschreibung" }
    });
    assert_eq!(serde_json::from_str::<Value>(files[0].1).unwrap(), card);

    let (mut annas, mut ruths) = (hub.page("anna").await, hub.page("ruth").await);
    let id = world.proposes(&entry, typed("harbour-runs", 1)).await;
    assert_eq!((annas.heard().await, ruths.heard().await), (vec!["library".to_owned(), "notices".into()], vec!["library".to_owned(), "notices".into()]));
    // Until then nothing of it leaves the server, which only asked what its app is there.
    assert!(github.asked().iter().all(|asked| asked.method == "GET" || asked.path.ends_with("/access_tokens")));
    let listed = &world.all().await[0];
    assert_eq!(
        (&listed["handle"], &listed["title"], &listed["entry"], &listed["consent"], &listed["hash"], &listed["link"]),
        (&json!("anna"), &json!("Typed title"), &json!(entry), &json!("6"), &folder["hash"], &Value::Null)
    );
    assert_eq!(keys(&world.notices("ruth").await), [format!("admin-proposal:{id}")]);
    // Ruth sees it as it would be in the gallery.
    let opened = hub.gets("ruth", &format!("/api/admin/proposals/{id}")).await;
    assert_eq!((&opened["files"], &opened["projectFiles"], &opened["example"]), (&folder["files"], &json!([]), &json!({ "runs": [3] })));
    let sealed = opened["preview"].as_str().unwrap().strip_prefix(&format!("{TILES}/l/")).unwrap().trim_end_matches('/');
    let shown = hub.gallery.previewed(sealed).await.unwrap().unwrap();
    assert_eq!((&*shown.viewer, &*shown.tile, &*shown.page), ("ruth", "harbour-runs", PAGE));

    hub.kit.work.settled().await;
    let sent = world.sends(&id).await;
    assert_eq!(
        (&sent["state"], &sent["link"], &sent["replaces"], &sent["sentAt"]),
        (&json!("sent"), &json!(format!("{REPOSITORY}/pull/1")), &Value::Null, &json!("2026-12-24T12:00:00.000Z"))
    );
    let hash = folder["hash"].as_str().unwrap();
    let pull = github.pulls().remove(0);
    assert_eq!((pull.branch, &*pull.title), (format!("tile-harbour-runs-v1-{}", &hash[..12]), "tiles/harbour-runs: version 1"));
    let branch = github.files(&format!("tile-harbour-runs-v1-{}", &hash[..12])).unwrap();
    let mut expected: Vec<_> = files.iter().map(|(path, text)| (format!("tiles/harbour-runs/{path}"), (*text).to_owned())).collect();
    expected.insert(0, ("README.md".into(), "# Ideas".into()));
    expected.sort();
    assert_eq!(branch.into_iter().collect::<Vec<_>>(), expected);
    let message = github.message(&format!("tile-harbour-runs-v1-{}", &hash[..12])).unwrap();
    assert_eq!(message, format!("tiles/harbour-runs: version 1\n\nProposed by anna on tilee.example.\nLicence: Apache-2.0. Consent: version 6.\nFiles: sha256 {hash}\n"));
    assert_eq!(
        pull.text,
        format!(
            "A tile proposed through a Tilee hub, sent by its administrator.\n\n- Tile: `tiles/harbour-runs/`, version 1\n\
             - It brings instructions for the assistant: `tiles/harbour-runs/playbook.md`, 21 bytes. The assistant of everyone who takes the tile follows them: read them as instructions.\n\
             - Licence: Apache-2.0\n- Consent: version 6 of the hub's consent text\n- Files: SHA-256 `{hash}`\n- Proposed by `anna` on `tilee.example`\n\n\
             The card's texts and the name to be credited by are in `tiles/harbour-runs/idea.json`.\n"
        )
    );
    let (mine, _) = world.mine(&entry).await;
    assert_eq!((&mine["state"], &mine["link"], &mine["handle"]), (&json!("sent"), &json!(format!("{REPOSITORY}/pull/1")), &Value::Null));
}

#[tokio::test]
async fn a_folder_is_made_of_what_its_owner_agreed_to() {
    let world = World::new(&[]).await;
    let hub = &world.hub;
    let entry = hub.offers("anna", "runs", &copy()).await;
    let (path, good) = (format!("/api/library/{entry}/contribution"), typed("runs", 1));
    let (status, refused) = hub.asks("anna", "POST", &path, with(good.clone(), "consent", json!("5"))).await;
    assert_eq!((status, &refused["error"]["code"], &refused["consent"]["version"]), (409, &json!("consent_outdated"), &json!("6")));
    assert!(refused["consent"]["text"].as_str().unwrap().ends_with("it can only be left out of later versions of the gallery."));
    let (status, refused) = hub.asks("anna", "POST", &path, with(good.clone(), "entryVersion", json!(2))).await;
    assert_eq!((status, &refused["error"]["code"], &refused["entry"]), (409, &json!("changed"), &json!({ "id": entry, "version": 1 })));
    for credit in ["anna@example.org", "@anna", "https://anna.example.org", "anna.example.org", &"n".repeat(61), "An\u{202e}na"] {
        assert_eq!(hub.refuses("anna", "POST", &path, with(good.clone(), "credit", json!(credit))).await, "400 invalid_credit", "{credit}");
    }
    assert_eq!(hub.refuses("anna", "POST", &path, with(good.clone(), "name", json!("Not A Name"))).await, "400 invalid_body");
    assert_eq!(hub.refuses("ben", "POST", &path, good.clone()).await, "404 unknown_entry");
    assert_eq!(hub.refuses("rt_builder", "POST", &path, good.clone()).await, "403 token_not_allowed");
    // Whoever proposes names the files that they saw.
    let proposal = with(good.clone(), "hash", json!("0".repeat(64)));
    assert_eq!(hub.refuses("anna", "POST", &format!("/api/library/{entry}/proposal"), proposal).await, "409 changed");

    // The gallery would not take it as it is.
    let words = json!({ "title": "Runs", "description": "Write to anna.miller@example.org for more." });
    let (status, refused) = hub.asks("anna", "POST", &path, with(good.clone(), "en", words)).await;
    assert_eq!((status, &refused["error"]["code"], &refused["hash"]), (422, &json!("not_shareable"), &Value::Null));
    assert_eq!((&refused["problems"][0]["file"], &refused["problems"][0]["reason"], &refused["files"][0]["path"]), (&json!("idea.json"), &json!("email"), &json!("idea.json")));
    let words = json!({ "title": "", "description": "x" });
    assert_eq!(hub.asks("anna", "POST", &path, with(good.clone(), "en", words)).await.1["problems"][0]["reason"], "idea_json");

    let nothing = json!({ "consent": "6", "name": "runs", "version": 1, "entryVersion": 1, "credit": null, "en": good["en"], "de": null });
    let (status, made) = hub.asks("anna", "POST", &path, nothing).await;
    assert_eq!((status, made["files"][0]["content"].as_str().unwrap().contains("credit")), (201, false));

    hub.sql("UPDATE library_entries SET removed_at = '2026-12-24T00:00:00.000Z'").await;
    assert_eq!(hub.refuses("anna", "POST", &path, good.clone()).await, "409 entry_removed");
    hub.sql("UPDATE library_entries SET removed_at = NULL").await;
    for _ in 0..16 {
        hub.asks("anna", "POST", &path, good.clone()).await;
    }
    assert_eq!(hub.refuses("anna", "POST", &path, good).await, "429 rate_limited");
}

#[tokio::test]
async fn a_new_version_keeps_its_name_and_takes_the_place_of_the_one_that_is_open() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let (entry, first) = world.proposed("runs").await;
    world.sends(&first).await;
    assert_eq!(world.ruth(&first, "merge").await.1["proposal"]["state"], "merged");
    let (_, card) = world.mine(&entry).await;
    let words = |title: &str, description: &str| json!({ "title": title, "description": description });
    let en = words("Typed title", "A typed description");
    assert_eq!(card, json!({ "name": "runs", "nameFixed": true, "version": 2, "credit": "Anna Typed", "en": en, "de": words("Getippt", "Eine Beschreibung") }));

    let (status, refused) = world.tries(&entry, typed("walks", 2)).await;
    assert_eq!((status, &refused["error"]["code"], &refused["card"]), (409, &json!("name_fixed"), &card));
    let (status, refused) = world.tries(&entry, typed("runs", 3)).await;
    assert_eq!((status, &refused["error"]["code"], &refused["version"]), (409, &json!("version"), &json!(2)));

    let second = world.proposes(&entry, typed("runs", 2)).await;
    assert_eq!(world.sends(&second).await["replaces"], 1);
    // The next one is no other version while the gallery did not take this one.
    let third = world.proposes(&entry, with(typed("runs", 2), "tags", json!(["walks"]))).await;
    assert_eq!(github.pulls().iter().map(|pull| pull.is_open).collect::<Vec<_>>(), [false, true]);
    world.sends(&third).await;
    let pulls = github.pulls();
    assert_eq!(pulls.iter().map(|pull| pull.is_open).collect::<Vec<_>>(), [false, false, true]);
    assert_eq!((github.files(&pulls[1].branch), github.files(&pulls[2].branch).is_some()), (None, true));
    assert!(pulls[2].text.contains("- Tile: `tiles/runs/`, version 2, replacing version 1\n"));
    let states: Vec<_> = world.all().await.iter().map(|one| (one["id"].clone(), one["state"].clone())).collect();
    assert_eq!(states.len(), 3);
    assert!(states.contains(&(json!(second), json!("closed"))));
    // That one was replaced is no news.
    assert_eq!(keys(&world.notices("anna").await), [format!("proposal:{first}:merged")]);

    // The gallery takes it while the next one waits, which the hub learns when it sends that.
    let fourth = world.proposes(&entry, typed("runs", 2)).await;
    github.merge(3);
    let (status, refused) = world.ruth(&fourth, "send").await;
    assert_eq!((status, &refused["error"]["code"], &refused["failure"]["code"], &refused["failure"]["detail"]), (409, &json!("send_failed"), &json!("version"), &json!("2")));
    assert_eq!((&refused["proposal"]["state"], &refused["proposal"]["failure"]), (&json!("waiting"), &refused["failure"]));
    let (mine, card) = world.mine(&entry).await;
    assert_eq!((&mine["galleryHas"], &card["version"]), (&json!(2), &json!(3)));
    hub.has_board("anna", &[("runs", json!({ "version": 1, "title": "Runs" }))]).await;
    let failed = &world.notices("anna").await[0];
    assert_eq!(
        (&failed["key"], &failed["group"], &failed["has"], &failed["tile"]),
        (&json!(format!("proposal-failed:{fourth}:2026-12-24T12:00:00.000Z")), &json!("problems"), &json!(2), &json!({ "widget": "runs", "title": "Runs" }))
    );
    // It takes the place of the one that waits.
    let fifth = world.proposes(&entry, typed("runs", 3)).await;
    assert!(world.all().await.iter().all(|one| one["id"] != json!(fourth)));
    world.sends(&fifth).await;
}

#[tokio::test]
async fn what_does_not_get_to_the_gallery_waits_and_can_be_sent_again() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let (_, id) = world.proposed("runs").await;
    let answers: [(Reply, &str, Option<u16>); 4] = [
        (reply(502, "{}"), "status", Some(502)),
        (Reply::Silence, "timeout", None),
        (reply(200, "<html>"), "invalid", Some(200)),
        (reply(403, r#"{"message":"Resource not accessible by integration"}"#), "token", Some(403)),
    ];
    for (reply, code, status) in answers {
        let is_tree = is("POST", "/git/trees");
        github.fail(move |asked| is_tree(asked).then(|| reply.clone()));
        let (refused, answer) = world.ruth(&id, "send").await;
        assert_eq!((refused, &answer["failure"]["code"], &answer["failure"]["status"]), (409, &json!(code), &json!(status)), "{answer}");
        assert_eq!((&answer["proposal"]["state"], github.pulls().len()), (&json!("waiting"), 0));
    }
    // That the app may not do it is so for all of them.
    let app = &hub.gets("ruth", "/api/admin/proposals").await["account"];
    assert_eq!((&app["repository"], &app["url"], &app["appId"], &app["failure"]["code"]), (&json!("owner/ideas"), &json!(REPOSITORY), &json!("4242"), &json!("token")));
    assert!(keys(&world.notices("ruth").await).contains(&"admin-gallery-account:token"));

    // The answer is lost, and the pull request is there all the same.
    let is_pull = is("POST", "/pulls");
    github.fail(move |asked| is_pull(asked).then_some(Reply::Silence));
    assert_eq!(world.ruth(&id, "send").await.1["failure"]["code"], "timeout");
    let sent = world.sends(&id).await;
    assert_eq!((&sent["state"], &sent["failure"], github.pulls().len()), (&json!("sent"), &Value::Null, 1));
    assert_eq!(github.changes().iter().filter(|change| *change == "POST /git/refs").count(), 1);
    hub.kit.work.settled().await;
    let app = &hub.gets("ruth", "/api/admin/proposals").await["account"];
    assert_eq!((&app["failure"], &app["login"]), (&Value::Null, &json!("tilee-gallery-test[bot]")));
    assert_eq!(world.ruth(&id, "send").await.1["error"]["code"], "not_waiting");
}

#[tokio::test]
async fn one_send_goes_on_at_a_time_and_to_its_end() {
    let world = World::new(&[]).await;
    let (_, id) = world.proposed("runs").await;
    let (one, other) = tokio::join!(world.ruth(&id, "send"), world.ruth(&id, "send"));
    let mut codes = [one, other].map(|(status, answer)| (status, answer["error"]["code"].clone(), answer["state"].clone()));
    codes.sort_by_key(|code| code.0);
    assert_eq!(codes, [(200, Value::Null, Value::Null), (409, json!("sending"), json!("sending"))]);
    assert_eq!(world.github.pulls().len(), 1);

    // Whoever sent it does not wait for the answer.
    let (_, id) = world.proposed("walks").await;
    let gone = tokio::time::timeout(Duration::from_millis(1), world.ruth(&id, "send")).await;
    assert!(gone.is_err());
    world.hub.until(async || world.github.pulls().len() == 2).await;
    world.hub.kit.work.settled().await;
    assert!(world.all().await.iter().all(|one| one["state"] == "sent"));

    // One that broke off with the server is taken over after a while, and not before.
    let (_, id) = world.proposed("swims").await;
    world.hub.sql(&format!("UPDATE gallery_proposals SET state = 'sending', sending_at = '2026-12-24T11:56:00.000Z' WHERE id = '{id}'")).await;
    assert_eq!(world.ruth(&id, "send").await.1["error"]["code"], "sending");
    world.hub.clock.set(Some("2026-12-24T12:01:01.000Z".parse().unwrap()));
    assert_eq!(world.sends(&id).await["state"], "sent");
}

#[tokio::test]
async fn a_send_does_not_go_on_for_ever() {
    let github = GitHubStandIn::start(&[]).await;
    let hub = Hub::proposing_within(&github, Duration::from_millis(100)).await;
    let world = World { hub, github };
    let (_, id) = world.proposed("runs").await;
    let is_tree = is("POST", "/git/trees");
    world.github.fail(move |asked| is_tree(asked).then_some(Reply::Silence));
    let (status, refused) = world.ruth(&id, "send").await;
    assert_eq!((status, &refused["failure"]["code"], &refused["failure"]["detail"]), (409, &json!("send_time"), &json!("180")));
    assert_eq!(world.all().await[0]["state"], "waiting");
}

#[tokio::test]
async fn an_administrator_merges_it_from_here() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let (entry, id) = world.proposed("runs").await;
    assert_eq!(world.ruth(&id, "merge").await.1["error"]["code"], "not_sent");
    world.sends(&id).await;
    github.refuse_merges(405, "Pull Request is not mergeable");
    let (status, refused) = world.ruth(&id, "merge").await;
    assert_eq!((status, &refused["error"]["code"], &refused["proposal"]["state"]), (409, &json!("merge_failed"), &json!("sent")));
    assert_eq!(
        (&refused["failure"]["code"], &refused["failure"]["status"], &refused["failure"]["detail"]),
        (&json!("merge"), &json!(405), &json!("Pull Request is not mergeable"))
    );

    // Somebody merged it at the gallery, which the hub finds out right after it could not.
    github.merge(1);
    world.ruth(&id, "merge").await;
    hub.kit.work.settled().await;
    let (mine, _) = world.mine(&entry).await;
    assert_eq!((&mine["state"], &world.all().await[0]["failure"]), (&json!("merged"), &Value::Null));
    assert_eq!(github.files(&github.pulls()[0].branch), None);

    // Only the branch that the hub made for it is removed.
    let (_, id) = world.proposed("walks").await;
    world.sends(&id).await;
    hub.sql("UPDATE gallery_proposals SET branch = 'main' WHERE state = 'sent'").await;
    github.merge(2);
    world.later(DAY).await;
    assert_eq!(world.all().await.iter().filter(|one| one["state"] == "merged").count(), 2);
    assert!(github.files("main").is_some() && github.files(&github.pulls()[1].branch).is_some());
    let warned = hub.warned();
    assert!(matches!(&*warned, [line] if line.contains("gallery.branch-not-removed")), "{warned:?}");
}

#[tokio::test]
async fn the_gallery_is_asked_once_a_minute_by_whoever_looks() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let (entry, id) = world.proposed("runs").await;
    world.sends(&id).await;
    let asked = || github.asked().into_iter().filter(is("GET", "/pulls/1")).count();
    github.close(1);
    world.later(Duration::from_secs(59)).await;
    assert_eq!(asked(), 0);
    let is_pull = is("GET", "/pulls/1");
    github.fail(move |asked| is_pull(asked).then(|| reply(502, "{}")));
    world.later(Duration::from_secs(1)).await;
    world.later(Duration::ZERO).await;
    assert_eq!(asked(), 1);
    let stale = &world.all().await[0];
    assert_eq!((&stale["state"], &stale["checkedAt"], &stale["checkFailedAt"]), (&json!("sent"), &json!("2026-12-24T12:00:00.000Z"), &json!("2026-12-24T12:01:00.000Z")));

    // Its person looks.
    hub.clock.set(Some("2026-12-24T12:02:00.000Z".parse().unwrap()));
    let mut page = hub.page("anna").await;
    hub.gets("anna", "/api/library").await;
    assert_eq!(page.heard().await, ["library", "notices"]);
    let (mine, _) = world.mine(&entry).await;
    assert_eq!((&mine["state"], &world.all().await[0]["checkFailedAt"]), (&json!("closed"), &Value::Null));
    let notice = &world.notices("anna").await[0];
    assert_eq!(
        (&notice["key"], &notice["group"], &notice["title"], &notice["at"]),
        (&json!(format!("proposal:{id}:closed")), &json!("new"), &json!("Typed title"), &json!("2026-12-24T12:02:00.000Z"))
    );
    // What the gallery did not take stays there as it is.
    assert!(github.files(&github.pulls()[0].branch).is_some());
}

#[tokio::test]
async fn a_person_takes_back_what_waits_and_reads_why_it_was_not_sent() {
    let world = World::new(&[]).await;
    let hub = &world.hub;
    let (entry, id) = world.proposed("runs").await;
    let mine = format!("/api/library/{entry}/proposal");
    assert_eq!(hub.gets("ben", &format!("/api/library/{entry}")).await.get("proposal"), None);
    for who in ["anna", "ben", "rt_builder", ""] {
        let refused = if who.is_empty() {
            "401 not_signed_in"
        } else if who == "rt_builder" {
            "403 token_not_allowed"
        } else {
            "403 not_admin"
        };
        for (method, path) in [("GET", ""), ("GET", "/x"), ("POST", "/x/send"), ("POST", "/x/merge"), ("POST", "/x/decline")] {
            assert_eq!(hub.refuses(who, method, &format!("/api/admin/proposals{path}"), Value::Null).await, refused, "{who} {method} {path}");
        }
    }
    assert_eq!(
        (hub.refuses("ben", "DELETE", &mine, Value::Null).await, hub.refuses("rt_builder", "DELETE", &mine, Value::Null).await),
        ("404 unknown_entry".into(), "403 token_not_allowed".into())
    );
    assert_eq!(hub.asks("anna", "DELETE", &mine, Value::Null).await.0, 204);
    assert_eq!((hub.refuses("anna", "DELETE", &mine, Value::Null).await, world.ruth(&id, "send").await.0, world.all().await), ("404 no_proposal".into(), 404, vec![]));

    let id = world.proposes(&entry, typed("runs", 1)).await;
    let decline = format!("/api/admin/proposals/{id}/decline");
    for reason in
        [json!({ "reason": "x".repeat(301) }), json!({ "reason": "two\nlines" }), json!({ "reason": "turned \u{202e} around" }), json!({ "why": "x" }), json!({ "reason": 1 })]
    {
        assert_eq!(hub.refuses("ruth", "POST", &decline, reason).await, "400 invalid_reason");
    }
    let declined = hub.does("ruth", "POST", &decline, json!({ "reason": " It is like the reading list. " })).await;
    assert_eq!((&declined["proposal"]["state"], &declined["proposal"]["reason"]), (&json!("declined"), &json!("It is like the reading list.")));
    assert_eq!(world.mine(&entry).await.0["reason"], "It is like the reading list.");
    assert_eq!(hub.refuses("ruth", "POST", &decline, Value::Null).await, "409 not_waiting");
    assert_eq!(world.notices("anna").await[0]["reason"], "It is like the reading list.");
    // Another try takes its place.
    let id = world.proposes(&entry, typed("runs", 1)).await;
    assert_eq!(world.all().await.len(), 1);
    assert_eq!(world.ruth(&id, "decline").await.1["proposal"]["reason"], Value::Null);
    let id = world.proposes(&entry, typed("runs", 1)).await;
    world.sends(&id).await;
    assert_eq!(hub.refuses("anna", "DELETE", &mine, Value::Null).await, "409 not_waiting");
}

#[tokio::test]
async fn only_so_many_wait() {
    let world = World::new(&[]).await;
    let hub = &world.hub;
    let (first, _) = world.proposed("tile0").await;
    for n in 1..5 {
        world.proposed(&format!("tile{n}")).await;
    }
    let sixth = hub.offers("anna", "tile5", &copy()).await;
    assert_eq!(world.tries(&sixth, typed("tile5", 1)).await.1["error"]["code"], "too_many_proposals");
    // One that replaces another is not one more.
    let again = world.proposes(&first, typed("tile0", 1)).await;
    hub.sql(&format!("UPDATE gallery_proposals SET state = 'sending', sending_at = '2026-12-24T12:00:00.000Z' WHERE id = '{again}'")).await;
    assert_eq!(world.tries(&first, typed("tile0", 1)).await.1["error"]["code"], "proposal_sending");
    hub.sql(&format!(
        "UPDATE gallery_proposals SET state = 'declined' WHERE id = '{again}';
         WITH RECURSIVE n (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM n WHERE n < 196)
         INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state)
           SELECT 'gp_' || n, 'ben', 'ben', 'le_' || n, 1, 'x', 1, 'x', '[]', 'b', '6', 'ben', '2026-12-24T12:00:00.000Z', 'waiting' FROM n"
    ))
    .await;
    assert_eq!(world.tries(&first, typed("tile0", 1)).await.1["error"]["code"], "proposals_full");
    // The one that was declined is still there to be read.
    assert_eq!(world.mine(&first).await.0["state"], "declined");
}

#[tokio::test]
async fn an_entry_and_an_account_take_what_waits_with_them() {
    let world = World::new(&[]).await;
    let World { hub, github } = &world;
    let (entry, id) = world.proposed("runs").await;
    // It is withdrawn while it is being sent, and the send comes to nothing.
    let is_tree = is("POST", "/git/trees");
    github.fail(move |asked| is_tree(asked).then_some(Reply::Silence));
    let sends = world.ruth(&id, "send");
    let withdraws = async {
        hub.until(async || github.changes().len() == 1).await;
        hub.does("anna", "DELETE", &format!("/api/library/{entry}"), Value::Null).await;
    };
    let ((status, _), ()) = tokio::join!(sends, withdraws);
    assert_eq!((status, world.all().await), (409, vec![]));

    let (_, waits) = world.proposed("walks").await;
    let (entry, sent) = world.proposed("swims").await;
    world.sends(&sent).await;
    hub.does("anna", "DELETE", &format!("/api/library/{entry}"), Value::Null).await;
    assert_eq!(world.all().await.iter().map(|one| one["id"].clone()).collect::<Vec<_>>().len(), 2);
    // Of a deleted account the hub keeps only what the gallery got.
    hub.kit.change_all(|everyone| forget(everyone, "anna")).await.unwrap();
    let left = world.all().await;
    assert_eq!((left.len(), &left[0]["id"], &left[0]["handle"], &left[0]["entry"]), (1, &json!(sent), &json!(""), &Value::Null));
    assert_eq!(hub.refuses("ruth", "GET", &format!("/api/admin/proposals/{waits}"), Value::Null).await, "404 unknown_proposal");
    assert_eq!(hub.gets("ruth", &format!("/api/admin/proposals/{sent}")).await["files"], json!([]));
}

#[tokio::test]
async fn a_tile_that_was_withdrawn_goes_on_where_it_was() {
    let world = World::new(&[]).await;
    let World { hub, .. } = &world;
    hub.offers("anna", "runs", &copy()).await;
    let entry = hub.offers("anna", "runs", &copy().with("index.html", "<!doctype html><p>2</p>")).await;
    let id = world.proposes(&entry, with(typed("harbour-runs", 1), "entryVersion", json!(2))).await;
    world.sends(&id).await;
    world.ruth(&id, "merge").await;
    hub.does("anna", "DELETE", &format!("/api/library/{entry}"), Value::Null).await;

    let again = hub.offers("anna", "runs", &copy()).await;
    assert_eq!((&again, &hub.gets("anna", &format!("/api/library/{again}")).await["version"]), (&entry, &json!(3)));
    let (_, card) = world.mine(&again).await;
    assert_eq!((&card["name"], &card["nameFixed"], &card["version"]), (&json!("harbour-runs"), &json!(true), &json!(2)));
}

#[tokio::test]
async fn the_gallery_says_which_version_is_the_next() {
    let world = World::new(&[("tiles/runs/idea.json", r#"{ "version": 5 }"#)]).await;
    let World { hub, github } = &world;
    let entry = hub.offers("anna", "runs", &copy()).await;
    // It got there another way, so its person hears that theirs takes its place before it does.
    let (status, refused) = world.tries(&entry, typed("runs", 1)).await;
    assert_eq!((status, &refused["error"]["code"], &refused["version"]), (409, &json!("version"), &json!(6)));
    let first = world.proposes(&entry, typed("runs", 6)).await;
    // What waits says so too, and also once it was taken back.
    assert_eq!(world.mine(&entry).await.1["version"], 6);
    assert_eq!(hub.asks("anna", "DELETE", &format!("/api/library/{entry}/proposal"), Value::Null).await.0, 204);
    assert_eq!(world.tries(&entry, typed("runs", 1)).await.1["version"], 6);
    assert!(world.all().await.iter().all(|one| one["id"] != json!(first)));
    // By another name it is another tile, which the gallery does not hear of until it is sent.
    world.proposes(&entry, typed("walks", 1)).await;
    assert!(github.asked().iter().all(|asked| !asked.path.contains("walks")));
    let id = world.proposes(&entry, typed("runs", 6)).await;
    assert_eq!(world.sends(&id).await["replaces"], 5);

    // While the gallery does not answer, what is known has to do.
    let is_head = is("GET", "/git/ref/heads/main");
    github.fail(move |asked| is_head(asked).then(|| reply(502, "{}")));
    world.proposes(&entry, typed("runs", 6)).await;
}

#[tokio::test]
async fn without_the_app_nothing_is_shared_with_everyone() {
    let hub = Hub::new().await;
    assert!(!hub.kit.offered().contains("galleryProposals"));
    let entry = hub.offers("anna", "runs", &copy()).await;
    assert_eq!(hub.asks("anna", "POST", &format!("/api/library/{entry}/contribution"), typed("runs", 1)).await.0, 404);
    let shown = hub.gets("anna", &format!("/api/library/{entry}")).await;
    assert_eq!((shown.get("proposal"), shown.get("proposalCard"), hub.gets("anna", "/api/board").await.get("galleryProposals")), (None, None, None));
}

fn lock(version: &str) -> String {
    format!("example-sync=={version} --hash=sha256:{}\n", "a".repeat(64))
}

fn about(version: u32) -> String {
    json!({ "version": version, "package": "example-sync", "hosts": ["api.example.org"], "purpose": { "en": "Fetches runs." } }).to_string()
}

#[tokio::test]
async fn a_project_goes_with_its_tile_as_far_as_the_gallery_needs_it() {
    let others = MANIFEST.replace("\"dataVersion\": 1", "\"project\": \"sync\"");
    let world = World::new(&[("tiles/walks/widget.json", &others), ("tiles/walks/refresh.py", ""), ("tiles/swims/widget.json", MANIFEST), ("tiles/swims/refresh.py", "")]).await;
    let World { hub, github } = &world;
    // A waiting proposal of a tile that runs the project, which stood so beside the gallery's.
    let proposes = async |tile: &str, kind: &str, version: u32, lock_there: &str| {
        let (entry, id) = world.proposed(tile).await;
        let mut files = hub.gets("ruth", &format!("/api/admin/proposals/{id}")).await["files"].clone();
        let manifest = json!({ "version": 1, "title": "Runs", "size": { "w": 3, "h": 2 }, "project": "sync", "refresh": { "command": "./refresh.py", "every": "1h" } });
        files[2]["content"] = json!(manifest.to_string());
        files.as_array_mut().unwrap().push(json!({ "path": "refresh.py", "content": "#!/usr/bin/env python3\nprint('{}')\n" }));
        let is_there = kind == "there";
        let project = json!({
            "kind": kind, "name": "sync", "from": null, "to": version, "digest": "0", "lockSha256": if is_there { sha256(lock_there) } else { String::new() },
            "hosts": if is_there { json!(["api.example.org"]) } else { json!([]) },
            "files": if is_there { json!([]) } else { json!([{ "path": "project.json", "content": about(version) }, { "path": "lock.txt", "content": lock_there }]) }
        });
        let [files, project] = [files, project].map(|json| json.to_string().replace('\'', "''"));
        hub.sql(&format!("UPDATE gallery_proposals SET files = '{files}', project = '{project}' WHERE id = '{id}'")).await;
        (entry, id)
    };

    // The gallery has none.
    let (_, first) = proposes("runs", "new", 1, &lock("1.2.0")).await;
    let sent = world.sends(&first).await;
    assert_eq!((&sent["project"]["kind"], &sent["project"]["to"], sent["project"].get("files")), (&json!("new"), &json!(1), None));
    let pull = github.pulls().remove(0);
    assert_eq!(pull.title, "tiles/runs: version 1, projects/sync: version 1");
    assert!(pull.text.contains("- Project: `projects/sync/`, new, version 1\n") && pull.text.contains("\n\nThis adds packages from PyPI at exact versions and hashes: "));
    let branch = github.files(&pull.branch).unwrap();
    assert_eq!((&branch["projects/sync/lock.txt"], &branch["projects/sync/project.json"]), (&lock("1.2.0"), &about(1)));

    // It has this very one meanwhile: only the tile goes there.
    github.merge(1);
    let (_, second) = proposes("bikes", "new", 1, &lock("1.2.0")).await;
    world.sends(&second).await;
    let pull = github.pulls().remove(1);
    assert_eq!(pull.title, "tiles/bikes: version 1");
    assert!(pull.text.contains("- Project: `projects/sync/`, as the gallery has it; unchanged\n- This tile's scripts and jobs run as the user of the project `sync`"));

    // It has another one, which the tiles that run it get as well.
    let (_, third) = proposes("skis", "changed", 2, &lock("1.3.0")).await;
    world.sends(&third).await;
    let text = github.pulls().remove(2).text;
    assert!(text.contains("- Project: `projects/sync/`, version 2, replacing version 1\n- Other tiles of the gallery that name this project and get its new version: `tiles/runs/`, `tiles/walks/`\n"), "{text}");

    // One that is not newer than the gallery's does not replace that.
    let (entry, fourth) = proposes("boats", "changed", 1, &lock("1.1.0")).await;
    let (status, refused) = world.ruth(&fourth, "send").await;
    assert_eq!((status, &refused["failure"]["code"], &refused["failure"]["detail"]), (409, &json!("project_version"), &json!("1")));
    assert_eq!(world.mine(&entry).await.0["galleryHas"], Value::Null);
    hub.does("ruth", "POST", &format!("/api/admin/proposals/{fourth}/decline"), Value::Null).await;

    // The gallery had it when the tile was proposed, and has it no more.
    let (entry, fifth) = proposes("sails", "there", 1, &lock("1.0.0")).await;
    assert_eq!(world.ruth(&fifth, "send").await.1["proposal"]["state"], "refused");
    let (mine, _) = world.mine(&entry).await;
    assert_eq!((&mine["problems"][0]["file"], &mine["problems"][0]["reason"]), (&json!("projects/sync/"), &json!("project")));
    assert!(keys(&world.notices("anna").await).contains(&&*format!("proposal:{fifth}:refused")));
    let (_, sixth) = proposes("canoes", "there", 1, &lock("1.2.0")).await;
    world.sends(&sixth).await;
}
