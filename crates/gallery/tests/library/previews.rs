//! The address at which somebody sees a tile before they take it.

use tilee_gallery::NotShown;

use crate::hub::{Copy, Hub, TILES};

fn sealed(address: &serde_json::Value) -> String {
    address.as_str().unwrap().strip_prefix(&format!("{TILES}/l/")).unwrap().strip_suffix('/').unwrap().to_owned()
}

#[tokio::test]
async fn a_preview_holds_while_the_version_is_there_and_the_person_signed_in() {
    let hub = Hub::new().await;
    let id = hub.offers("anna", "runs", &Copy::of("Runs")).await;
    let path = format!("/api/library/{id}?lang=de");
    let first = sealed(&hub.gets("ben", &path).await["preview"]);
    let shown = hub.gallery.previewed(&first).await.unwrap().unwrap();
    assert_eq!((&*shown.viewer, &*shown.tile, &*shown.page, shown.language.to_string().as_str()), ("ben", "runs", "<p>Runs</p>", "de"));

    hub.offers("anna", "runs", &Copy::of("Runs").with("index.html", "<p>Walks</p>")).await;
    assert_eq!(hub.gallery.previewed(&first).await.unwrap(), Err(NotShown::Gone));
    let second = sealed(&hub.gets("ben", &path).await["preview"]);
    assert_eq!(hub.gallery.previewed(&second).await.unwrap().unwrap().page, "<p>Walks</p>");
    hub.sql("DELETE FROM sessions WHERE user_id = 'ben'").await;
    assert_eq!(hub.gallery.previewed(&second).await.unwrap(), Err(NotShown::Forbidden));
    assert_eq!(hub.gallery.previewed("made-up").await.unwrap(), Err(NotShown::Forbidden));
}

#[tokio::test]
async fn an_owner_sees_the_copy_that_they_would_offer() {
    let hub = Hub::new().await;
    hub.brings("anna", "runs", &Copy::of("Runs")).await;
    let address = sealed(&hub.gets("anna", "/api/library/prepared/runs").await["preview"]);
    assert_eq!(hub.gallery.previewed(&address).await.unwrap().unwrap().page, "<p>Runs</p>");
    hub.brings("anna", "runs", &Copy::of("Walks")).await;
    assert_eq!(hub.gallery.previewed(&address).await.unwrap(), Err(NotShown::Gone));
}

#[tokio::test]
async fn starters_and_ideas_have_previews_too() {
    let hub = Hub::new().await;
    for id in ["st_todo", "gi_product_packing-list"] {
        let entry = hub.gets("ben", &format!("/api/library/{id}")).await;
        let shown = hub.gallery.previewed(&sealed(&entry["preview"])).await.unwrap().unwrap();
        assert_eq!((entry["files"][0]["content"].as_str().unwrap(), &*shown.tile), (&*shown.page, entry["widget"].as_str().unwrap()));
    }
}
