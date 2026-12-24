use serde_json::{Value, json};
use tilee_storage::{Clock, Directory, Settings};

use super::{NOW, Server, settings};

impl Server {
    fn asks_of_pages(&self, question: &Value) -> Value {
        self.ask(NOW, &json!({ "pages": question }))
    }

    /// Switches an account's page on, with the choice of being listed.
    pub fn opens_page(&self, account: &str, listed: bool) {
        let page = json!({ "enabled": true, "about": "Hello", "indexing": false, "background": true, "listed": listed });
        self.asks_of_pages(&json!({ "setPage": { "account": account, "page": page } }));
    }

    fn shows_page(&self, account: &str) -> bool {
        self.asks_of_pages(&json!({ "isShown": { "account": account } })) == json!(true)
    }
}

#[test]
fn a_page_is_off_until_it_is_chosen() {
    let server = Server::with_people();
    let off = json!({ "enabled": false, "about": "", "indexing": false, "background": false, "listed": false });
    let on = json!({ "enabled": true, "about": "Notes", "indexing": true, "background": false, "listed": true });
    assert_eq!(server.asks_of_pages(&json!({ "page": { "account": "1" } })), off);
    assert_eq!(server.asks_of_pages(&json!({ "setPage": { "account": "1", "page": on } })), off);
    assert_eq!(server.asks_of_pages(&json!({ "setPage": { "account": "1", "page": off } })), on);
    assert_eq!(server.asks_of_pages(&json!({ "page": { "account": "1" } })), off);
}

#[test]
fn a_page_is_shown_while_it_is_on_and_its_account_is_served() {
    let server = Server::with_people();
    assert!(!server.shows_page("1"));
    server.opens_page("1", false);
    server.opens_page("3", true);
    assert!(server.shows_page("1") && server.shows_page("3") && !server.shows_page("2"));
    let choir = json!({ "handle": "choir", "name": "The choir", "kind": "page", "about": "Hello" });
    assert_eq!(server.asks_of_pages(&json!("listed")), json!([choir]));
    // The choir is Anna's alone.
    server.suspend("1");
    assert!(!server.shows_page("1") && !server.shows_page("3"));
    assert_eq!(server.asks_of_pages(&json!("listed")), json!([]));
}

#[test]
fn an_address_of_the_servers_own_is_nobodys_page() {
    let server = Server::with_people();
    for handle in ["settings", "me"] {
        server.does("UPDATE users SET handle = ? WHERE id = '1'", &[handle]);
        server.opens_page("1", true);
        assert!(!server.shows_page("1"), "{handle}");
    }
}

#[test]
fn a_server_without_pages_shows_none() {
    let server = Server::with_people();
    server.opens_page("1", true);
    let without = Server { directory: Directory::open(server.dir.path(), Settings { pages: false, ..settings() }, Clock::new()).unwrap(), ..server };
    assert!(!without.shows_page("1"));
    assert_eq!(without.asks_of_pages(&json!("listed")), json!([]));
    assert_eq!(without.asks_of_pages(&json!({ "page": { "account": "1" } }))["enabled"], true);
}

#[test]
fn an_account_allows_the_hosts_it_named_last() {
    let server = Server::with_people();
    let set = |hosts: &[&str]| server.asks_of_pages(&json!({ "setHosts": { "account": "1", "hosts": hosts } }));
    let hosts = || server.asks_of_pages(&json!({ "hosts": { "account": "1" } }));
    let allows = |account: &str, host: &str| server.asks_of_pages(&json!({ "allowsHost": { "account": account, "host": host } }));
    let any = || server.asks_of_pages(&json!({ "allowAnyHost": { "accounts": ["1", "2", "1", "x"] } }));
    assert_eq!(any(), json!([]));
    set(&["b.example", "a.example"]);
    set(&["c.example", "a.example"]);
    assert_eq!(hosts(), json!(["a.example", "c.example"]));
    assert_eq!((allows("1", "a.example"), allows("1", "b.example"), allows("2", "a.example")), (json!(true), json!(false), json!(false)));
    assert_eq!(any(), json!(["1"]));
    set(&[]);
    assert_eq!(hosts(), json!([]));
}
