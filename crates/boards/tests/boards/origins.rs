use tilee_boards::View;
use tilee_boards::origins::{self, Author, Origin, Whose};
use tilee_storage::Visitor;

use crate::hub::{Hub, tile};

const TAKEN: &str = r#""from": {"entry": "le_abcdefghijkl", "version": 1, "by": "Whoever it says"}"#;

/// Anna's tile, which says this of itself.
async fn todo(hub: &Hub, says: &str) {
    let comma = if says.is_empty() { "" } else { "," };
    let manifest = format!(r#"{{"version": 1, "title": "Todo"{comma} {says}}}"#);
    hub.has("anna", View::Published, &[("widgets/todo/widget.json", &manifest), ("widgets/todo/index.html", "")]);
}

async fn notes(hub: &Hub, origin: Origin) {
    hub.kit.change_all(move |everyone| origins::note(everyone, "anna", &tile("anna", "todo").name, &origin)).await.unwrap();
}

async fn whose(hub: &Hub) -> Whose {
    let board = hub.boards.board("anna", View::Published).await.unwrap();
    let name = tile("anna", "todo").name;
    hub.kit.look_at_all(move |everyone| origins::whose(everyone, "anna", &name, &board.tiles[&name].manifest)).await.unwrap()
}

fn is(key: &str, author: Option<Author>) -> Whose {
    Whose { key: key.to_owned(), author }
}

#[tokio::test]
async fn a_page_that_says_nothing_is_its_owners_whatever_was_noted() {
    let hub = Hub::with_people().await;
    notes(&hub, Origin::Entry { entry: "le_abcdefghijkl".into(), by: Some("Ben".into()), account: Some("ben".into()) }).await;
    todo(&hub, "").await;
    assert_eq!(whose(&hub).await, is("", None));
}

#[tokio::test]
async fn a_taken_page_is_by_whom_the_hub_noted_and_not_by_whom_it_says() {
    let hub = Hub::with_people().await;
    todo(&hub, TAKEN).await;
    let unknown = is("unknown:entry:le_abcdefghijkl", Some(Author::Unknown));
    assert_eq!(whose(&hub).await, unknown);

    notes(&hub, Origin::Entry { entry: "le_another00000".into(), by: Some("Ben".into()), account: Some("ben".into()) }).await;
    assert_eq!(whose(&hub).await, unknown);

    notes(&hub, Origin::Entry { entry: "le_abcdefghijkl".into(), by: Some("Ben".into()), account: Some("ben".into()) }).await;
    assert_eq!(whose(&hub).await, is("entry:le_abcdefghijkl", Some(Author::Gallery { name: "Ben".into() })));

    // Ben's account ends, and Ben's name with it.
    hub.kit.change_all(|everyone| origins::forget(everyone, "ben", "Tilee")).await.unwrap();
    assert_eq!(whose(&hub).await, is("entry:le_abcdefghijkl", Some(Author::Gallery { name: "Tilee".into() })));
}

#[tokio::test]
async fn a_starter_names_nobody() {
    let hub = Hub::with_people().await;
    todo(&hub, r#""from": {"entry": "st_todo", "version": 1, "by": "Tilee"}"#).await;
    notes(&hub, Origin::Starter { entry: "st_todo".into() }).await;
    assert_eq!(whose(&hub).await, is("starter:st_todo", None));
}

#[tokio::test]
async fn a_source_is_known_by_its_id_and_its_name() {
    let hub = Hub::with_people().await;
    todo(&hub, r#""from": {"source": "builds", "version": "1"}"#).await;
    notes(&hub, Origin::Source { id: "ps_1".into(), name: "other".into() }).await;
    assert_eq!(whose(&hub).await, is("unknown:source:builds", Some(Author::Unknown)));
    notes(&hub, Origin::Source { id: "ps_2".into(), name: "builds".into() }).await;
    assert_eq!(whose(&hub).await, is("source:ps_2", Some(Author::Source { name: "builds".into() })));

    // A take into the same name is what counts from then on.
    notes(&hub, Origin::Entry { entry: "ps_2".into(), by: None, account: None }).await;
    assert_eq!(whose(&hub).await.author, Some(Author::Unknown));
}

/// What other areas decide for several people at once.
#[tokio::test]
async fn who_sees_a_tile_is_asked_in_the_step_that_decides_by_it() {
    let hub = Hub::with_people().await;
    hub.has_tiles("anna", &["todo", "plan", "mine"]);
    let boards = hub.boards.clone();
    let board = boards.board("anna", View::Published).await.unwrap();
    let seen = hub.kit.look_at_all(move |everyone| {
        let board = boards.here("anna", View::Published).unwrap_or(board);
        let ben = Visitor::User { id: "ben".into() };
        board.tiles.keys().filter_map(|name| Some(board.seen(everyone, &ben, "anna", name).transpose()?.map(|_| name.to_string()))).collect::<Result<Vec<_>, _>>()
    });
    assert_eq!(seen.await.unwrap(), ["plan", "todo"]);
}
