//! What the library shows is found by everybody.

use std::time::Duration;

use tilee_rules::Language;

use crate::hub::{Hub, RAIN, TODO, Tile, WEATHER};

const WETTER: Tile = ("Wetter", "Regen, Wind und Temperatur", "<!doctype html><p>Vorhersage</p>");

#[tokio::test]
async fn a_thing_is_found_by_its_better_language() {
    let hub = Hub::new().await;
    hub.offers("le_todo", None, "1", Some(TODO)).await;
    hub.offers("st_weather", Some(Language::En), "1", Some(WEATHER)).await;
    hub.offers("st_weather", Some(Language::De), "1", Some(WETTER)).await;
    assert_eq!(hub.finds("SELECT entry_id || ' ' || lang FROM library_vectors ORDER BY 1").await, ["le_todo ", "st_weather de", "st_weather en"]);
    assert_eq!(hub.names(RAIN, None).await.unwrap(), ["st_weather"]);
    assert_eq!(hub.names("Wetter mit Regen und Wind", None).await.unwrap(), ["st_weather"]);
    assert_eq!(hub.names("tasks to tick off", None).await.unwrap(), ["le_todo"]);
}

#[tokio::test]
async fn only_what_has_another_mark_is_read_and_only_another_text_is_sent() {
    let hub = Hub::new().await;
    hub.offers("le_todo", None, "1", Some(TODO)).await;
    hub.offers("le_weather", None, "1", Some(WEATHER)).await;
    assert_eq!(*hub.library.read.lock().unwrap(), ["le_todo", "le_weather"]);
    hub.offers("le_todo", None, "2", Some(TODO)).await;
    assert_eq!(hub.library.read.lock().unwrap()[2..], ["le_todo"]);
    assert_eq!(hub.sent(), ["Todo", "Weather"]);
    hub.offers("le_todo", None, "3", Some(("To do", "Errands", ""))).await;
    assert_eq!(hub.sent()[2..], ["To do"]);
    assert_eq!(hub.names("tasks to tick off", None).await.unwrap(), <[&str; 0]>::default());
}

#[tokio::test]
async fn what_it_does_not_show_any_more_is_found_by_nobody() {
    let hub = Hub::new().await;
    hub.offers("le_weather", None, "1", Some(WEATHER)).await;
    hub.withdraws("le_weather").await;
    assert_eq!(hub.names(RAIN, None).await.unwrap(), <[&str; 0]>::default());
    assert_eq!(hub.finds("SELECT entry_id FROM library_vectors").await, <[&str; 0]>::default());
}

#[tokio::test]
async fn a_vector_goes_with_what_a_person_offered() {
    let hub = Hub::new().await;
    hub.sql("INSERT INTO library_entries (id, user_id, widget, version, created_at) VALUES ('le_weather', 'anna', 'weather', 1, '2026-01-01T00:00:00.000Z')").await;
    hub.offers("le_weather", None, "1", Some(WEATHER)).await;
    hub.offers("st_weather", Some(Language::En), "1", Some(WEATHER)).await;
    hub.sql("DELETE FROM users WHERE id = 'anna'").await;
    assert_eq!(hub.finds("SELECT entry_id FROM library_vectors").await, ["st_weather"]);
}

#[tokio::test]
async fn one_that_cannot_be_read_or_is_refused_keeps_nothing_else_from_being_found() {
    let hub = Hub::new().await;
    hub.service.is(|service| service.refuses = Some("Tasks"));
    hub.offers("le_todo", None, "1", Some(TODO)).await;
    assert_eq!(hub.said(), ["warn index.refused thing=le_todo code=too_large"]);
    hub.offers("le_broken", None, "1", None).await;
    let said = hub.said();
    assert!(matches!(&said[..], [line] if line.starts_with("warn index.unread thing=le_broken ")), "{said:?}");
    hub.withdraws("le_broken").await;
    hub.offers("le_weather", None, "1", Some(WEATHER)).await;
    assert_eq!(hub.names(RAIN, None).await.unwrap(), ["le_weather"]);
    assert_eq!(hub.sent(), ["Todo", "Weather"]);
}

#[tokio::test]
async fn a_change_is_taken_in_before_anybody_searches_by_meaning_again() {
    let hub = Hub::new().await;
    hub.offers("le_weather", None, "1", Some(WEATHER)).await;
    assert!(hub.names(RAIN, None).await.is_some());
    hub.service.is(|service| service.takes.texts = Duration::from_millis(300));
    let (offers, near) = tokio::join!(hub.offers("le_todo", None, "1", Some(TODO)), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        hub.names(RAIN, None).await
    });
    assert_eq!((offers, near), ((), None));
    assert_eq!(hub.names(RAIN, None).await.unwrap(), ["le_weather"]);
}
