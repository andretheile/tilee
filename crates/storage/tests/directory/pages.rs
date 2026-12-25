use tilee_storage::pages::{ListedPage, Page};
use tilee_storage::{Clock, Directory, Kind, Named, Settings};

use super::{Server, settings};

impl Server {
    /// Switches an account's page on, with the choice of being listed.
    pub fn opens_page(&self, account: &'static str, listed: bool) {
        let page = Page { enabled: true, about: "Hello".into(), indexing: false, background: true, listed };
        self.now(move |everyone| everyone.set_page(account, &page));
    }

    fn page(&self, account: &'static str) -> Page {
        self.now(|everyone| everyone.page(account))
    }

    fn shows_page(&self, account: &'static str) -> bool {
        self.now(|everyone| everyone.page_is_shown(account))
    }

    fn listed_pages(&self) -> Vec<ListedPage> {
        self.now(|everyone| everyone.listed_pages())
    }
}

#[test]
fn a_page_is_off_until_it_is_chosen() {
    let server = Server::with_people();
    let on = Page { enabled: true, about: "Notes".into(), indexing: true, background: false, listed: true };
    let choose = |page: Page| server.now(move |everyone| everyone.set_page("1", &page));
    assert_eq!((server.page("1"), choose(on.clone())), (Page::default(), Page::default()));
    assert_eq!((choose(Page::default()), server.page("1")), (on, Page::default()));
}

#[test]
fn a_page_is_shown_while_it_is_on_and_its_account_is_served() {
    let server = Server::with_people();
    assert!(!server.shows_page("1"));
    server.opens_page("1", false);
    server.opens_page("3", true);
    assert!(server.shows_page("1") && server.shows_page("3") && !server.shows_page("2"));
    let choir = ListedPage { whose: Named { handle: "choir".into(), name: "The choir".into() }, kind: Kind::Page, about: "Hello".into() };
    assert_eq!(server.listed_pages(), [choir]);
    // The choir is Anna's alone.
    server.suspend("1");
    assert!(!server.shows_page("1") && !server.shows_page("3"));
    assert_eq!(server.listed_pages(), []);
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
    assert_eq!(without.listed_pages(), []);
    assert!(without.page("1").enabled);
}

#[test]
fn an_account_allows_the_hosts_it_named_last() {
    let server = Server::with_people();
    let set = |hosts: &[&str]| {
        let hosts: Vec<String> = hosts.iter().map(ToString::to_string).collect();
        server.now(move |everyone| everyone.set_hosts("1", &hosts));
    };
    let hosts = || server.now(|everyone| everyone.hosts("1"));
    let allows = |account: &'static str, host: &'static str| server.now(move |everyone| everyone.allows_host(account, host));
    set(&["b.example", "a.example"]);
    set(&["c.example", "a.example"]);
    assert_eq!(hosts(), ["a.example", "c.example"]);
    assert_eq!((allows("1", "a.example"), allows("1", "b.example"), allows("2", "a.example")), (true, false, false));
    set(&[]);
    assert!(hosts().is_empty());
}
