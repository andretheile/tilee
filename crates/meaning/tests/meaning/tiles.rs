//! The vectors of published tiles are as the boards are.

use std::time::Duration;

use tilee_kit::Deleted;
use tilee_search::{LENGTH, PREPARATION};

use crate::hub::{Hub, TODO, Tile, WEATHER};

const WEATHER_IN_RED: Tile = (WEATHER.0, WEATHER.1, "<!doctype html><style>p { color: red }</style><p>Weather forecast</p><script>// rain and wind\n</script>");
const ERRANDS: Tile = (TODO.0, "Tasks and errands", TODO.2);

#[tokio::test]
async fn each_published_tile_has_one() {
    let hub = Hub::new().await;
    hub.service.is(|service| service.takes.texts = Duration::from_millis(20));
    hub.sends("anna", "draft", &[("notes", TODO)]).await;
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO)]).await;
    hub.publishes("ben", &[("todo", TODO)]).await;
    assert_eq!(hub.vectors().await, ["anna/todo", "anna/weather", "ben/todo"]);
    assert_eq!(hub.finds("SELECT DISTINCT model FROM widget_vectors").await, [format!("hash+{PREPARATION}")]);
    let forms = hub.finds("SELECT DISTINCT part || ' ' || length(text_hash) || ' ' || length(vector) || ' ' || length(embedded_at) FROM widget_vectors").await;
    assert_eq!(forms, [format!("0 64 {} 24", LENGTH * 4)]);

    // One text after the other, and first those that every request is compared with.
    assert_eq!(hub.service.most_at_once(), 1);
    let asked = hub.service.asked();
    assert!(asked.iter().all(|(task, _)| task == "document"));
    assert_eq!(asked.iter().map(|(_, texts)| texts.len()).collect::<Vec<_>>(), [16, 16, 1, 1, 1]);
    let weather = "title: Weather | text: Weather forecast: rain, wind and temperature\nWeather forecast\n// rain and wind";
    assert!(asked.iter().any(|(_, texts)| texts == &[weather]));
}

#[tokio::test]
async fn another_text_gets_another_one_and_the_same_text_none() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO)]).await;
    assert_eq!(hub.sent().len(), 2);
    hub.publishes("anna", &[("weather", WEATHER_IN_RED), ("todo", TODO)]).await;
    assert_eq!(hub.sent().len(), 2);
    hub.publishes("anna", &[("weather", WEATHER_IN_RED), ("todo", ERRANDS)]).await;
    assert_eq!(hub.sent()[2..], ["Todo"]);
}

#[tokio::test]
async fn that_of_a_tile_that_left_goes_at_once() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO)]).await;
    hub.service.is(|service| service.is_down = true);
    hub.publishes("anna", &[("todo", TODO)]).await;
    assert_eq!(hub.vectors().await, ["anna/todo"]);
}

#[tokio::test]
async fn publishing_waits_for_nothing() {
    let hub = Hub::new().await;
    hub.settles().await;
    hub.service.is(|service| service.takes.texts = Duration::from_secs(60));
    let sends = hub.sends("anna", "published", &[("todo", TODO)]);
    tokio::time::timeout(Duration::from_secs(5), sends).await.unwrap();
    assert_eq!(hub.vectors().await, <[&str; 0]>::default());
}

#[tokio::test]
async fn a_text_that_is_refused_is_not_sent_again_until_it_is_another_one() {
    let hub = Hub::new().await;
    hub.service.is(|service| service.refuses = Some("Tasks"));
    let refused = |who: &str| vec![format!("warn index.refused account=@{who} code=too_large")];
    hub.publishes("anna", &[("todo", TODO)]).await;
    assert_eq!(hub.said(), refused("anna"));
    // Another tile comes and goes.
    hub.publishes("anna", &[("todo", TODO), ("weather", WEATHER)]).await;
    hub.publishes("anna", &[("todo", TODO)]).await;
    assert_eq!(hub.sent(), ["Todo", "Weather"]);
    // The tile of somebody else is another one.
    hub.publishes("ben", &[("todo", TODO)]).await;
    assert_eq!(hub.said(), refused("ben"));
    hub.publishes("anna", &[("todo", ERRANDS)]).await;
    assert_eq!(hub.said(), refused("anna"));
    // And so it is one that left and came back.
    hub.publishes("anna", &[]).await;
    hub.publishes("anna", &[("todo", ERRANDS)]).await;
    assert_eq!(hub.said(), refused("anna"));
    assert_eq!(hub.sent().len(), 5);
}

#[tokio::test]
async fn a_service_that_is_away_is_asked_again_after_longer_and_longer() {
    let hub = Hub::new().await;
    hub.service.is(|service| service.is_down = true);
    hub.settles().await;
    hub.said();
    // These come before their time, since they are asked for.
    for _ in 0..8 {
        hub.looks().await;
    }
    let waits: Vec<_> = hub.said().iter().map(|line| line.strip_prefix("warn index.retry in_seconds=").unwrap().split(' ').next().unwrap().to_owned()).collect();
    assert_eq!(waits[..], ["10", "20", "40", "80", "160", "320", "600", "600"][8 - waits.len()..]);
    assert_eq!(hub.waiting(), 2.0);

    // While it is away nobody asks it for a board.
    hub.publishes("anna", &[("todo", TODO)]).await;
    assert_eq!((hub.said(), hub.waiting()), (vec![], 3.0));
    hub.service.is(|service| (service.is_down, service.is_loading) = (false, true));
    hub.looks().await;
    assert_eq!(hub.said(), ["warn index.retry in_seconds=600 why=loading"]);
    hub.service.is(|service| service.is_loading = false);
    hub.looks().await;
    assert_eq!((hub.vectors().await, hub.waiting()), (vec!["anna/todo".to_owned()], 0.0));
    // It goes on by itself again.
    hub.publishes("ben", &[("todo", TODO)]).await;
    assert_eq!(hub.vectors().await, ["anna/todo", "ben/todo"]);
}

#[tokio::test]
async fn a_start_finds_what_is_missing() {
    let hub = Hub::new().await;
    hub.service.is(|service| service.is_down = true);
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO)]).await;
    hub.publishes("ben", &[("todo", TODO)]).await;
    hub.said();
    hub.service.is(|service| service.is_down = false);
    let hub = hub.starts_again().await;
    hub.settles().await;
    assert_eq!(hub.vectors().await, ["anna/todo", "anna/weather", "ben/todo"]);

    // Nothing is sent when nothing is missing, and those of another preparation are made anew.
    let sent = hub.sent().len();
    let hub = hub.starts_again().await;
    hub.settles().await;
    assert_eq!(hub.sent().len(), sent);
    hub.sql("UPDATE widget_vectors SET model = 'hash+p0' WHERE user_id = 'anna'; INSERT INTO widget_vectors SELECT user_id, 'gone', part, text_hash, model, vector, embedded_at FROM widget_vectors WHERE user_id = 'ben'").await;
    let hub = hub.starts_again().await;
    hub.settles().await;
    assert_eq!(hub.sent().len(), sent + 2);
    assert_eq!(hub.vectors().await, ["anna/todo", "anna/weather", "ben/todo"]);
    assert_eq!(hub.finds("SELECT DISTINCT model FROM widget_vectors").await, [format!("hash+{PREPARATION}")]);
}

#[tokio::test]
async fn another_model_makes_all_of_them_anew() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("weather", WEATHER), ("todo", TODO)]).await;
    hub.publishes("ben", &[("todo", TODO)]).await;
    for model in ["other@2", "other@3"] {
        hub.service.is(|service| service.model = model.into());
        hub.looks().await;
        assert_eq!(hub.finds("SELECT model FROM widget_vectors").await, vec![format!("{model}+{PREPARATION}"); 3]);
        // Also when it was away in between.
        hub.service.is(|service| service.is_down = true);
        hub.looks().await;
        assert_eq!(hub.said(), ["warn index.retry in_seconds=5 why=loading"]);
        hub.service.is(|service| service.is_down = false);
    }
}

#[tokio::test]
async fn nothing_is_kept_for_an_account_that_is_gone() {
    let hub = Hub::new().await;
    hub.publishes("anna", &[("todo", TODO)]).await;
    hub.service.is(|service| service.takes.texts = Duration::from_millis(300));
    hub.sends("anna", "published", &[("todo", TODO), ("weather", WEATHER)]).await;
    hub.sql("DELETE FROM users WHERE id = 'anna'").await;
    hub.kit.tell(&Deleted { account: "anna".into() });
    hub.settles().await;
    assert_eq!((hub.vectors().await.len(), hub.waiting()), (0, 0.0));
}
