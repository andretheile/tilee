//! What everybody is shown, and to whom.

use serde_json::{Value, json};

use crate::hub::{Copy, Hub, TILES};

#[tokio::test]
async fn everybody_is_shown_what_people_offer_then_the_starters_then_the_ideas() {
    let hub = Hub::new().await;
    let first = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    hub.clock.move_by(1000);
    let second = hub.offers("ben", "notes", &Copy::of("Notes")).await;
    let all = hub.gets("ben", "/api/library").await;
    let ids: Vec<_> = all["entries"].as_array().unwrap().iter().map(|entry| entry["id"].as_str().unwrap()).collect();
    assert_eq!(ids[..2], [&*second, &*first]);
    let kinds: Vec<_> = ids[2..].iter().map(|id| &id[..3]).collect();
    let starters = kinds.iter().filter(|kind| **kind == "st_").count();
    assert!(starters > 5 && kinds[..starters].iter().all(|kind| *kind == "st_") && kinds.len() > starters && kinds[starters..].iter().all(|kind| *kind == "gi_"), "{ids:?}");
    assert!(ids[2..2 + starters].is_sorted() && ids[2 + starters..].is_sorted());
}

#[tokio::test]
async fn an_offer_says_who_made_it_and_what_is_in_it() {
    let hub = Hub::new().await;
    let refresh = json!({ "version": 1, "title": "Runs", "description": "Counts the runs", "size": { "w": 4, "h": 3 },
        "refresh": { "command": "./refresh.py", "every": "1h", "secrets": ["RUNS_KEY"] } });
    let copy = Copy::of("Runs").with("widget.json", &refresh.to_string()).with("refresh.py", "get('https://api.example.org/runs')\n");
    let id = hub.offers("anna", "runs", &copy).await;
    let mut entry = hub.offered("ben").await.remove(0);
    let preview = entry["preview"].take();
    assert!(preview.as_str().unwrap().starts_with(&format!("{TILES}/l/")), "{preview}");
    assert_eq!(
        entry,
        json!({
            "id": id, "version": 1, "title": "Runs", "description": "Counts the runs", "tags": [], "by": { "name": "Anna" }, "size": entry["size"], "hasScript": true,
            "contacts": ["api.example.org"], "wantsSecrets": ["RUNS_KEY"], "taken": 0, "mine": false, "starter": false, "widget": "runs", "offeredAt": "2026-12-24T12:00:00.000Z",
            "preview": null
        })
    );
    assert_eq!(hub.offered("anna").await[0]["mine"], true);
}

#[tokio::test]
async fn an_entry_is_given_with_the_files_that_a_take_writes() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs").with("playbook.md", "Ask how far.\n")).await;
    let whole = hub.gets("ben", &format!("/api/library/{id}")).await;
    let files: Vec<_> = whole["files"].as_array().unwrap().iter().map(|file| file["path"].as_str().unwrap()).collect();
    assert_eq!((files, &whole["example"], &whole["playbook"], whole.get("instructions")), (vec!["index.html", "widget.json"], &json!({ "runs": [3] }), &json!(true), None));
    assert_eq!(whole["hash"].as_str().unwrap().len(), 64);
    for none in ["le_aaaaaaaaaaaa", "st_no-such", "gi_product_none", "gj_product_thresy", "x"] {
        assert_eq!(hub.refuses("ben", "GET", &format!("/api/library/{none}"), Value::Null).await, "404 unknown_entry", "{none}");
    }
}

#[tokio::test]
async fn starters_and_ideas_are_told_in_the_readers_language() {
    let hub = Hub::new().await;
    let title = async |id: &str, language: &str| hub.gets("ben", &format!("/api/library/{id}{language}")).await["title"].clone();
    assert_eq!((title("st_todo", "").await, title("st_todo", "?lang=de").await, title("st_todo", "?lang=xx").await), (json!("To-do"), json!("Aufgaben"), json!("To-do")));
    hub.sql("UPDATE users SET language = 'de' WHERE id = 'ben'").await;
    assert_eq!(title("st_todo", "").await, "Aufgaben");
    let ideas = async |language: &str| hub.gets("ben", &format!("/api/gallery/ideas{language}")).await["ideas"][0].clone();
    let (own, english) = (ideas("").await, ideas("?lang=en").await);
    assert!(own["id"] == english["id"] && own["title"] != english["title"] && english.get("needs").is_some(), "{own} {english}");
}

#[tokio::test]
async fn an_idea_names_its_gallery_and_the_project_that_it_runs() {
    let hub = Hub::new().await;
    let idea = hub.gets("ben", "/api/library/gi_product_garmin-coach").await;
    assert_eq!(idea["gallery"], json!({ "id": "product", "host": null }));
    assert_eq!((&idea["project"]["name"], idea["project"]["digest"].as_str().unwrap().len()), (&json!("thresy"), 64));
    // Its title follows whoever looks at the tile that is taken.
    let manifest = idea["files"].as_array().unwrap().iter().find(|file| file["path"] == "widget.json").unwrap()["content"].as_str().unwrap();
    assert_eq!(serde_json::from_str::<Value>(manifest).unwrap()["en"]["title"], idea["title"]);
    // Without its project it is nothing.
    hub.sql("INSERT INTO gallery_project_marks (gallery, name, hidden_at) VALUES ('product', 'thresy', '2026-12-24T12:00:00.000Z')").await;
    assert_eq!(hub.refuses("ben", "GET", "/api/library/gi_product_garmin-coach", Value::Null).await, "404 unknown_entry");
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let all = hub.gets("ben", "/api/library").await.to_string();
    assert!(!all.contains("gi_product_garmin-coach") && all.contains("gi_product_packing-list"));
}

#[tokio::test]
async fn nobody_is_shown_what_was_taken_down_or_whose_owner_is_suspended() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let one = format!("/api/library/{id}");
    assert_eq!(hub.offered("ben").await.len(), 1);
    hub.sql("UPDATE library_entries SET removed_at = '2026-12-24T12:00:00.000Z'; INSERT INTO library_starters (name, hidden_at) VALUES ('todo', '2026-12-24T12:00:00.000Z')").await;
    for path in [&*one, "/api/library/st_todo"] {
        assert_eq!(hub.refuses("ben", "GET", path, Value::Null).await, "404 unknown_entry");
    }
    // The owner is told in the dialog of the tile.
    assert_eq!(hub.gets("anna", "/api/library/standing/runs").await["entry"]["removed"], true);
    assert_eq!(hub.refuses("anna", "POST", "/api/library", json!({ "widget": "runs", "consent": "1", "shown": "0".repeat(64) })).await, "409 entry_removed");
    hub.sql("UPDATE library_entries SET removed_at = NULL; UPDATE users SET suspended_at = '2026-12-24T12:00:00.000Z' WHERE id = 'anna'").await;
    assert_eq!(hub.refuses("ben", "GET", &one, Value::Null).await, "404 unknown_entry");
    hub.sql("UPDATE users SET suspended_at = NULL").await;
    assert_eq!(hub.gets("ben", &one).await["title"], "Runs");
}

#[tokio::test]
async fn a_search_finds_what_has_every_word_that_counts() {
    let hub = Hub::new().await;
    let named = hub.offers("anna", "runs", &Copy::of("Marathon")).await;
    let told = json!({ "version": 1, "title": "Shoes", "description": "For the marathon", "size": { "w": 4, "h": 3 } });
    let described = hub.offers("ben", "shoes", &Copy::of("Shoes").with("widget.json", &told.to_string())).await;
    let found = async |request: &str| {
        let answer = hub.gets("ben", &format!("/api/library?q={request}")).await;
        assert_eq!(answer["by"], "words");
        answer["entries"].as_array().unwrap().iter().map(|entry| (entry["id"].as_str().unwrap().to_owned(), entry["score"].clone())).collect::<Vec<_>>()
    };
    // What is called so comes first.
    assert_eq!(found("build%20me%20a%20Marathon%20tile").await, [(named, Value::Null), (described.clone(), Value::Null)]);
    assert_eq!(found("marathon%20shoes").await, [(described, Value::Null)]);
    assert_eq!(found("Aufgaben").await[0].0, "st_todo");
    assert_eq!(found("a%20tile").await, []);
    for wrong in ["", "%20", &"a".repeat(501)] {
        assert_eq!(hub.refuses("ben", "GET", &format!("/api/library?q={wrong}"), Value::Null).await, "400 invalid_query");
    }
    for _ in 0..26 {
        found("x").await;
    }
    assert_eq!(hub.refuses("ben", "GET", "/api/library?q=runs", Value::Null).await, "429 rate_limited");
    assert_eq!(hub.asks("anna", "GET", "/api/library?q=runs", Value::Null).await.0, 200);
}

#[tokio::test]
async fn a_builder_reads_the_library_and_nothing_else_acts_in_it() {
    let hub = Hub::new().await;
    let id = hub.offers("ben", "notes", &Copy::of("Notes")).await;
    let entry = &hub.offered("rt_builder").await[0];
    // A preview is for eyes.
    assert_eq!((entry["title"].clone(), entry.get("preview")), (json!("Notes"), None));
    hub.gets("rt_builder", &format!("/api/library/{id}")).await;
    for (who, method, path) in [
        ("rt_builder", "GET", "/api/library/prepared/notes"),
        ("rt_builder", "GET", "/api/library/standing/notes"),
        ("rt_builder", "POST", "/api/library"),
        ("rt_builder", "DELETE", "/api/library/le_aaaaaaaaaaaa"),
        ("rt_builder", "PUT", "/api/workspace/offers/notes"),
        ("rt_assistant", "GET", "/api/library"),
        ("bw_anna", "GET", "/api/library"),
        ("bw_anna", "GET", "/api/gallery/ideas"),
        ("ben", "POST", "/api/library/check"),
    ] {
        assert_eq!(hub.refuses(who, method, path, json!({ "widget": "notes", "files": [] })).await, "403 token_not_allowed", "{who} {method} {path}");
    }
    assert_eq!(hub.asks("", "GET", "/api/library", Value::Null).await.0, 401);
}
