//! What others are told of a change once it is kept.

use std::collections::BTreeSet;
use std::sync::Arc;

use tilee_kit::live::{Event, Topic};
use tilee_kit::{Everyone, Kit};

/// Collected while something is changed, so that whoever is concerned in several ways hears of each thing once.
#[derive(Default)]
pub(crate) struct Tells {
    /// Whose pages ask for something again, and for what.
    again: BTreeSet<(&'static str, String)>,
    events: Vec<(String, Event)>,
    /// Public links that ended, by their hash.
    links: Vec<String>,
    /// People who are no longer to be found as the writers of a tile, each with the tile.
    unnamed: Vec<(String, Vec<String>)>,
    page: bool,
}

impl Tells {
    /// These accounts' pages ask for something again (`shares`, `asks`).
    pub fn again<S: Into<String>>(&mut self, what: &'static str, accounts: impl IntoIterator<Item = S>) {
        self.again.extend(accounts.into_iter().map(|account| (what, account.into())));
    }

    /// What is shared with these accounts is another now, and what waits for them may be.
    pub fn shared<S: Into<String>>(&mut self, accounts: impl IntoIterator<Item = S>) {
        for account in accounts {
            let account = account.into();
            self.again("notices", [account.clone()]);
            self.again("shared", [account]);
        }
    }

    pub fn event(&mut self, account: &str, event: Event) {
        self.events.push((account.to_owned(), event));
    }

    /// Whoever looks at the owner's page may see something else there.
    pub fn page(&mut self) {
        self.page = true;
    }

    /// A public link shows nothing any more, also where it is open.
    pub fn link_ended(&mut self, hash: String) {
        self.links.push(hash);
    }

    /// The stored writers of the owner's tile become nobody where they are one of these.
    pub fn forget_writers(&mut self, tile: &str, persons: Vec<String>) {
        if !persons.is_empty() {
            self.unnamed.push((tile.to_owned(), persons));
        }
    }

    /// Has all of it told once the change is kept, about the tiles of `owner`.
    pub fn once_kept(self, everyone: &Everyone<'_>, kit: &Arc<Kit>, owner: &str) {
        let happened = everyone.logged();
        let (kit, owner) = (Arc::clone(kit), owner.to_owned());
        everyone.after(move || {
            for (tile, persons) in self.unnamed {
                // It is done before anything that is asked of the account from now on.
                drop(kit.change(&owner, move |own| Ok(own.forget_writers(&tile, &persons)?)));
            }
            for (what, account) in self.again {
                kit.live.tell(&Topic::Account(account.into()), &Event::changed(what));
            }
            for (account, event) in self.events {
                kit.live.tell(&Topic::Account(account.into()), &event);
            }
            if self.page {
                kit.live.tell(&Topic::Page(owner.as_str().into()), &Event::changed("page"));
            }
            for link in self.links {
                kit.live.end(&Topic::Link(link.into()));
            }
            for (kind, with) in happened.iter().filter_map(|code| means(code)) {
                kit.happened(kind, [("account", owner.as_str().into()), ("with", with.into())]);
            }
        });
    }
}

/// What a line in an account's log of shares means for who has the tile, as the server's monitoring reads it. Nothing for
/// a change of what they may do with it.
fn means(code: &str) -> Option<(&'static str, &'static str)> {
    let (is_shared, with) = match code {
        "share.person_shared" | "share.person_shared_edit" => (true, "person"),
        "share.person_stopped" | "share.person_left" => (false, "person"),
        "share.list_shared" | "share.list_shared_edit" => (true, "list"),
        "share.list_stopped" | "share.list_deleted" | "share.people_ended_lists" => (false, "list"),
        "share.instance_shared" | "share.instance_shared_edit" => (true, "everyone"),
        "share.instance_stopped" | "share.people_ended_instance" => (false, "everyone"),
        "share.page_on" => (true, "page"),
        "share.page_off" | "share.people_ended_page" => (false, "page"),
        "share.link_created" | "share.link_replaced" => (true, "link"),
        "share.link_revoked" => (false, "link"),
        "share.unpublished" => (false, "all"),
        _ => return None,
    };
    Some((if is_shared { "tile.shared" } else { "tile.unshared" }, with))
}
