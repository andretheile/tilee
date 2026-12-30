//! What is found for a request in somebody's own words.

use std::time::Duration;

use serde_json::{Value, json};
use tilee_stand_ins::EmbeddingStandIn;

use crate::hub::{Copy, Hub};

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

/// The names of the matches: their own tiles, and the entries by their ids.
fn names(answer: &Value) -> Vec<&str> {
    answer["matches"].as_array().unwrap().iter().map(|one| one["widget"].as_str().or_else(|| one["entry"]["id"].as_str()).unwrap()).collect()
}

fn tile(title: &str, more: Value) -> Value {
    let mut manifest = json!({ "version": 1, "title": title, "size": { "w": 4, "h": 3 } });
    manifest.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    manifest
}

#[tokio::test]
async fn a_builder_finds_what_is_there_before_it_builds() {
    let hub = Hub::new().await;
    hub.offers("ben", "marathon", &Copy::of("Marathon")).await;
    let from = json!({ "from": { "entry": "st_weather", "version": 1, "by": "Tilee" } });
    let german = json!({ "de": { "title": "Wolkenbilder" }, "description": "Umbrella or not" });
    let find = async |who: &str, request: &str| hub.does(who, "POST", "/api/widgets/search", json!({ "q": request })).await;
    hub.has_board("anna", &[("forecast", tile("Weather", german))]).await;
    // Of two that fit as well, the tile that somebody has already comes first.
    let found = find("rt_builder", "Build me a weather tile").await;
    assert_eq!((&found["by"], names(&found)), (&json!("words"), vec!["forecast", "st_weather"]));
    assert_eq!(found["matches"][0], json!({ "kind": "own", "widget": "forecast", "title": "Weather", "description": "Umbrella or not", "score": null }));
    let entry = &found["matches"][1]["entry"];
    assert_eq!((&found["matches"][1]["kind"], &entry["title"], &entry["score"], &entry["starter"]), (&json!("entry"), &json!("Weather"), &Value::Null, &json!(true)));
    // Only a page has previews.
    assert_eq!(entry.get("preview"), None);
    assert_ne!(find("anna", "weather").await["matches"][1]["entry"].get("preview"), None);
    // In either language, by the name of its folder too, and what is only said of it comes after what it is called.
    assert_eq!(names(&find("anna", "Wolkenbilder").await), ["forecast"]);
    assert_eq!(names(&find("anna", "forecast").await)[0], "forecast");
    assert_eq!(names(&find("anna", "umbrella").await), ["forecast"]);
    // Of somebody else there is what they offer, and never a tile.
    assert_eq!(names(&find("ben", "Wolkenbilder").await), Vec::<&str>::new());

    // What was taken from an entry stands for it.
    hub.has_board("anna", &[("rain", tile("Weather", from))]).await;
    assert_eq!(names(&find("anna", "weather").await), ["rain"]);
    assert_eq!(hub.gets("anna", "/api/library?q=weather").await["entries"][0]["id"], "st_weather");
    let lists: Vec<_> = ["a", "b", "c", "d"].map(|name| (name, tile("List", json!({})))).into();
    hub.has_board("anna", &lists).await;
    assert_eq!(names(&find("anna", "list").await), ["a", "b", "c"]);
}

#[tokio::test]
async fn both_searches_count_together_and_only_a_person_and_their_builder_look_for_tiles() {
    let hub = Hub::new().await;
    let refused = async |who: &str, body: Value| hub.refuses(who, "POST", "/api/widgets/search", body).await;
    for wrong in [json!({}), json!({ "q": "" }), json!({ "q": " " }), json!({ "q": "a".repeat(501) }), json!({ "q": 1 })] {
        assert_eq!(refused("anna", wrong).await, "400 invalid_body");
    }
    let weather = json!({ "q": "weather" });
    for (who, answer) in [("", "401 not_signed_in"), ("bw_anna", "403 token_not_allowed"), ("rt_assistant", "403 token_not_allowed")] {
        assert_eq!(refused(who, weather.clone()).await, answer);
    }
    for _ in 0..15 {
        hub.does("rt_builder", "POST", "/api/widgets/search", weather.clone()).await;
        hub.gets("anna", "/api/library?q=weather").await;
    }
    assert_eq!(refused("anna", weather.clone()).await, "429 rate_limited");
    assert_eq!(hub.refuses("anna", "GET", "/api/library?q=weather", Value::Null).await, "429 rate_limited");
    hub.does("ben", "POST", "/api/widgets/search", weather).await;
}

#[tokio::test]
async fn a_request_finds_what_means_the_same_as_soon_as_all_is_known() {
    const PLANTS: &str = "when which plant needs water next";
    let service = EmbeddingStandIn::start().await;
    let hub = Hub::with_meaning(&service).await;
    let of_ben = |about: &str| Copy::of("Garden").with("widget.json", &tile("Garden", json!({ "description": about })).to_string()).with("index.html", "<p>");
    let find = async |request: &str| hub.does("rt_builder", "POST", "/api/widgets/search", json!({ "q": request })).await;
    let listed = async |request: &str| hub.gets("anna", &format!("/api/library?q={}", request.replace(' ', "%20"))).await;

    service.is(|service| service.takes.texts = Duration::from_millis(400));
    let id = hub.offers("ben", "garden", &of_ben("When which plant needs water next")).await;
    // Nobody waits for the service, and nobody misses what is new.
    let found = find("plant").await;
    assert_eq!((&found["by"], names(&found), &found["matches"][0]["score"]), (&json!("words"), vec![&*id], &Value::Null));
    service.is(|service| service.takes.texts = Duration::ZERO);

    hub.has_board("anna", &[("plants", tile("Garden", json!({ "description": "When which plant needs water next" })))]).await;
    hub.settles().await;
    let found = find(PLANTS).await;
    // Their own tile comes before an entry that says the same.
    assert_eq!((&found["by"], names(&found)[..2].to_vec()), (&json!("meaning"), vec!["plants", &id]));
    let score = found["matches"][0]["score"].as_f64().unwrap();
    assert!((0.25..=1.0).contains(&score) && (score * 1000.0).fract().abs() < 1e-6, "{score}");
    assert_eq!((&found["matches"][1]["score"], &found["matches"][1]["entry"]["score"]), (&json!(score), &json!(score)));
    // The gallery has no tiles of theirs.
    let list = listed(PLANTS).await;
    assert_eq!((&list["by"], &list["entries"][0]["id"], &list["entries"][0]["score"]), (&json!("meaning"), &json!(id), &json!(score)));

    // What was taken from an entry stands for it.
    hub.has_board("anna", &[("plants", tile("Garden", json!({ "description": "When which plant needs water next", "from": { "entry": id, "version": 1, "by": "Ben" } })))]).await;
    hub.settles().await;
    assert!(!names(&find(PLANTS).await).contains(&&*id));
    // What is gone is found no more, also where an administrator's command took it away.
    hub.does("ben", "DELETE", &format!("/api/library/{id}"), Value::Null).await;
    hub.settles().await;
    let is_listed = async |id: &str, request: &str| listed(request).await["entries"].as_array().unwrap().iter().any(|one| one["id"] == id);
    assert!(!is_listed(&id, PLANTS).await);
    let weather = hub.gets("anna", "/api/library/st_weather").await["description"].as_str().unwrap().replace(|c: char| !c.is_ascii_alphanumeric(), " ");
    assert!(is_listed("st_weather", &weather).await);
    hub.sql("INSERT INTO library_starters (name, taken, hidden_at) VALUES ('weather', 0, '2026-12-24T00:00:00.000Z')").await;
    hub.until(async || !hub.gets("ben", "/api/library").await.to_string().contains("st_weather")).await;
    assert_eq!((is_listed("st_weather", &weather).await, &listed(&weather).await["by"]), (false, &json!("meaning")));
}

#[tokio::test]
async fn what_only_has_the_words_is_found_after_what_means_the_same() {
    let service = EmbeddingStandIn::start().await;
    let hub = Hub::with_meaning(&service).await;
    let find = async |request: &str| hub.does("rt_builder", "POST", "/api/widgets/search", json!({ "q": request })).await;
    // The service reads neither the name of a folder nor what an entry is filed under. In place of the model it has numbers
    // of words, and a word whose number is that of a frequent one would be near to much of the library: these two are not.
    hub.has_board("anna", &[("honey", tile("Errands", json!({}))), ("week", tile("Honey", json!({ "description": "What is left in the cellar" })))]).await;
    hub.settles().await;
    let found = find("honey").await;
    assert_eq!((&found["by"], names(&found)), (&json!("meaning"), vec!["week", "honey"]));
    assert!(found["matches"][0]["score"].is_f64() && found["matches"][1]["score"].is_null(), "{found}");
    let found = find("household").await;
    assert_eq!((&found["by"], names(&found), &found["matches"][0]["entry"]["score"]), (&json!("meaning"), vec!["st_shopping"], &Value::Null));
    let listed = hub.gets("anna", "/api/library?q=household").await;
    assert_eq!((&listed["by"], &listed["entries"][0]["id"], &listed["entries"][0]["score"]), (&json!("meaning"), &json!("st_shopping"), &Value::Null));
    // What was taken from an entry stands for it here too.
    hub.has_board("anna", &[("household", tile("Errands", json!({ "from": { "entry": "st_shopping", "version": 1, "by": "Tilee" } })))]).await;
    hub.settles().await;
    assert_eq!(names(&find("household").await), ["household"]);
}

#[tokio::test]
async fn the_texts_of_the_library_are_known_in_each_language_that_they_have() {
    let service = EmbeddingStandIn::start().await;
    let hub = Hub::with_meaning(&service).await;
    hub.offers("ben", "runs", &Copy::of("Runs")).await;
    hub.settles().await;
    let texts: Vec<_> = service.asked().into_iter().filter(|(task, texts)| task == "document" && texts.len() == 1).flat_map(|(_, texts)| texts).collect();
    let titled = |title: &str| texts.iter().filter(|text| text.starts_with(&format!("title: {title} |"))).collect::<Vec<_>>();
    let (english, german) = (titled("Weather"), titled("Wetter"));
    assert_eq!((english.len(), german.len(), titled("Runs").len(), titled("Packing list").len()), (1, 1, 1, 1));
    // With the words of the page, which a starter has in both languages.
    assert!(!english[0].contains("{{t.") && !german[0].contains("{{t."), "{english:?} {german:?}");
    assert_ne!(english[0].split_once('|').unwrap().1, german[0].split_once('|').unwrap().1);
}
