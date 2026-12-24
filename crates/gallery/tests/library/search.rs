//! What is found for a request in somebody's own words.

use serde_json::{Value, json};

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
    let names = |answer: &Value| {
        let name = |one: &Value| one["widget"].as_str().unwrap_or_else(|| one["entry"]["id"].as_str().unwrap()).to_owned();
        answer["matches"].as_array().unwrap().iter().map(name).collect::<Vec<_>>()
    };
    hub.has_board("anna", &[("forecast", tile("Weather", german))]).await;
    // Of two that fit as well, the tile that somebody has already comes first.
    let found = find("rt_builder", "Build me a weather tile").await;
    assert_eq!((&found["by"], names(&found)), (&json!("words"), vec!["forecast".to_owned(), "st_weather".to_owned()]));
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
    assert_eq!(names(&find("ben", "Wolkenbilder").await), Vec::<String>::new());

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
