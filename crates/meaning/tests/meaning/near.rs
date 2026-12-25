//! What answers a request, and when that cannot be said by meaning.

use std::time::{Duration, Instant};

use tilee_kit::Log;
use tilee_kit::settings::Wrong;
use tilee_meaning::{Meaning, On};
use tilee_rules::Language;

use crate::hub::{Hub, RAIN, Shelf, TODO, Tile, WEATHER, env, parts};

const NONE: [&str; 0] = [];
/// It has something of [`RAIN`], and less than [`WEATHER`] has.
const SAILING: Tile = ("Sailing", "Wind and weather", "");

#[tokio::test]
async fn an_account_finds_its_own_tiles_and_what_the_library_has() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO), ("sailing", SAILING)]).await;
    hub.publishes("ben", &[("rain", WEATHER)]).await;
    hub.offers("st_weather", Some(Language::En), "1", Some(WEATHER)).await;
    let near = hub.near(RAIN, Some("anna")).await.unwrap();
    let names: Vec<_> = near.own.iter().map(|(tile, _)| &**tile).collect();
    assert_eq!(names, ["weather", "sailing"]);
    assert!(near.own[0].1 > near.own[1].1 && near.own[1].1 >= 0.25 && near.own[0].1 <= 1.0, "{near:?}");
    // The same text is as near wherever it is.
    assert_eq!(near.library, [("st_weather".to_owned(), near.own[0].1)]);

    assert_eq!(hub.names(RAIN, Some("ben")).await.unwrap(), ["rain", "st_weather"]);
    assert_eq!(hub.names(RAIN, None).await.unwrap(), ["st_weather"]);
    assert_eq!(hub.names("something else entirely", Some("anna")).await.unwrap(), NONE);
    // The service gets the request, and nothing with it.
    let requests: Vec<_> = hub.service.asked().into_iter().filter(|(task, _)| task == "query").map(|(_, texts)| texts).collect();
    assert_eq!(requests, [[RAIN], [RAIN], [RAIN], ["something else entirely"]]);
}

#[tokio::test]
async fn as_good_ones_come_by_their_names() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("c", WEATHER), ("a", WEATHER), ("b", WEATHER)]).await;
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["a", "b", "c"]);
}

#[tokio::test]
async fn it_goes_by_the_words_while_the_service_is_away_or_slow() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER)]).await;
    hub.service.is(|service| service.is_down = true);
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    hub.service.is(|service| (service.is_down, service.is_loading) = (false, true));
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    hub.service.is(|service| (service.is_loading, service.takes.request) = (false, Duration::from_secs(4)));
    let begun = Instant::now();
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    assert!((Duration::from_millis(2450)..Duration::from_millis(3500)).contains(&begun.elapsed()), "{:?}", begun.elapsed());
    hub.service.is(|service| service.takes.request = Duration::ZERO);
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["weather"]);

    // Once a round found it away, nobody waits for it until another one finds it there.
    hub.service.is(|service| service.is_down = true);
    hub.looks().await;
    assert_eq!(hub.said(), ["warn index.retry in_seconds=5 why=loading"]);
    hub.service.is(|service| service.is_down = false);
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    hub.looks().await;
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["weather"]);
}

#[tokio::test]
async fn it_goes_by_the_words_while_a_tile_has_no_vector_yet() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER)]).await;
    hub.service.is(|service| service.takes.texts = Duration::from_millis(500));
    hub.sends("anna", "published", &[("weather", WEATHER), ("todo", TODO)]).await;
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    // It is no matter to others.
    assert_eq!(hub.names(RAIN, Some("ben")).await.unwrap(), NONE);
    hub.settles().await;
    assert_eq!(hub.names("tasks to tick off", Some("anna")).await.unwrap(), ["todo"]);

    // One whose text is refused will never have one.
    hub.service.is(|service| service.refuses = Some("Errands"));
    hub.publishes("anna", &[("weather", WEATHER), ("errands", ("Errands", "", ""))]).await;
    assert_eq!(hub.said(), ["warn index.refused account=@anna code=too_large"]);
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["weather"]);
}

#[tokio::test]
async fn vectors_of_two_models_are_never_compared() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER), ("sailing", SAILING)]).await;
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["weather", "sailing"]);
    hub.service.is(|service| service.model = "real".into());
    assert_eq!(hub.names(RAIN, Some("anna")).await, None);
    hub.settles().await;
    assert_eq!(hub.sent().len(), 4);
    // With a real model everything is closer together, so more is asked of what answers.
    assert_eq!(hub.names(RAIN, Some("anna")).await.unwrap(), ["weather"]);
}

#[tokio::test]
async fn not_every_hub_has_it() {
    let made = |mode: &str, address: &str| {
        let data = tempfile::tempdir().unwrap();
        let env = env(&data, &[("MODE", mode), ("PUBLIC_ORIGIN", "http://localhost:4400"), ("EMBED_URL", address), ("WORKSPACE_DIR", data.path().to_str().unwrap())]);
        let (kit, boards, _, net) = parts(&env, Log::new(Box::new(|_| {})));
        Meaning::new(&env, On { kit: &kit, net: &net, boards: &boards }, Shelf::default()).map(|made| made.is_some())
    };
    assert_eq!(made("server", " http://board-embed:8080 "), Ok(true));
    assert_eq!(made("server", ""), Ok(false));
    assert_eq!(made("local", "http://board-embed:8080"), Ok(false));
    for wrong in ["board-embed:8080", "http://board-embed:8080/v1", "ftp://board-embed", "http://a:b@board-embed", "http://board-embed?x"] {
        let why = format!("EMBED_URL must be an http address without a path, such as http://board-embed:8080; got \"{wrong}\"");
        assert_eq!(made("server", wrong), Err(Wrong(why)));
    }
}
