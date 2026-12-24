use std::time::Duration;

use tilee_boards::{Address, View};
use tilee_rules::addresses::{Server, Tile};
use tilee_storage::Visitor;

use crate::hub::{Hub, tile};

const TILES: &str = "http://localhost:4401";

fn far(tile: &str) -> Tile {
    Tile::read(tile, &Server::read("tilee.example").unwrap()).unwrap()
}

/// What a hub finds at an address that a page got.
fn found(hub: &Hub, address: &str) -> Option<Address> {
    let (path, query) = address.strip_prefix(TILES).unwrap().split_once('?').unwrap_or_else(|| (address.strip_prefix(TILES).unwrap(), ""));
    hub.boards.addressed(path, query)
}

#[tokio::test]
async fn an_address_says_what_it_is_of_and_for_whom_while_it_holds() {
    let hub = Hub::with_people().await;
    // So long that no key holds them by chance.
    let (owner, other) = ("anna-of-the-long-name", "ben-of-the-long-name");
    let todo = || tile(owner, "todo");
    let lists = vec!["l".repeat(16); 40];
    let all = [
        Address::Own { tile: todo(), view: View::Draft },
        Address::Own { tile: todo(), view: View::Published },
        Address::Shared { tile: todo(), viewer: other.into() },
        Address::Elsewhere { tile: far("@dora@far.example:8443/todo"), viewer: other.into() },
        Address::OnPage { tile: todo(), visitor: Visitor::Anonymous },
        Address::OnPage { tile: todo(), visitor: Visitor::User { id: other.into() } },
        Address::OnPage { tile: todo(), visitor: Visitor::StandIn { lists: Vec::new() } },
        Address::OnPage { tile: todo(), visitor: Visitor::StandIn { lists } },
        Address::OnPage { tile: todo(), visitor: Visitor::Link { hash: "abc".into() } },
        Address::Linked { link: "abc".into() },
    ];
    // Within another address that is for the same one. There is none of anything from another server.
    for of in all.iter().filter(|of| !matches!(of, Address::Elsewhere { .. })) {
        let sealed = hub.kit.seal("picture", of);
        assert_eq!(hub.kit.unseal::<Address>("picture", &sealed).as_ref(), Some(of));
    }
    let addresses: Vec<_> = all.iter().map(|of| hub.boards.address(of.clone())).collect();
    for (of, address) in all.iter().zip(&addresses) {
        assert_eq!(found(&hub, address).as_ref(), Some(of), "{address}");
        // The page's own fields come after.
        assert_eq!(found(&hub, &if address.contains('?') { format!("{address}&locale=de") } else { address.clone() }).as_ref(), Some(of));
    }
    assert!(addresses[0].starts_with("http://localhost:4401/w/anna-of-the-long-name/todo/?v=draft&t="));
    // A tile that reads its own address learns nobody's name.
    assert!(addresses[2..].iter().all(|address| !address.contains(owner) && !address.contains(other)));
    hub.clock.set(Some(hub.clock.now() + Duration::from_hours(14)));
    assert!(addresses.iter().all(|address| found(&hub, address).is_none()));
}

#[tokio::test]
async fn an_address_opens_nothing_else() {
    let hub = Hub::with_people().await;
    let own = hub.boards.address(Address::Own { tile: tile("anna", "todo"), view: View::Draft });
    let shared = hub.boards.address(Address::Shared { tile: tile("anna", "todo"), viewer: "ben".into() });
    let changed = [
        own.replace("anna", "ben"),
        own.replace("todo", "plan"),
        own.replace("draft", "published"),
        own.replace("draft", "other"),
        own.split_once("&t=").unwrap().0.to_owned(),
        own.replace("/?", "?"),
        own.replace("/w/", "/x/"),
        shared.replace("/s/", "/v/"),
        shared.replace("/s/", "/p/"),
        format!("{TILES}/"),
        format!("{TILES}//"),
        format!("{TILES}/w/anna/"),
    ];
    for address in changed {
        assert_eq!(found(&hub, &address), None, "{address}");
    }
}

#[tokio::test]
async fn a_hub_without_accounts_has_plain_addresses() {
    let hub = Hub::new(&[("MODE", "local"), ("WORKSPACE_DIR", "/nowhere")]);
    let own = Address::Own { tile: tile("local", "todo"), view: View::Draft };
    assert_eq!(hub.boards.address(own.clone()), "http://localhost:4401/w/local/todo/");
    assert_eq!(hub.boards.addressed("/w/local/todo/", ""), Some(own));
    assert_eq!(hub.boards.addressed("/w/anna/todo/", ""), None);
}
