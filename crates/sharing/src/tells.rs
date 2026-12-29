//! What others are told of a change once it is kept.

use std::collections::BTreeSet;
use std::sync::Arc;

use tilee_channels::AskedBy;
use tilee_kit::live::{Event, Line, Topic};
use tilee_kit::{Answer, Everyone};

use crate::Sharing;

/// Collected while something is changed, so that whoever is concerned in several ways hears of each thing once.
#[derive(Default)]
pub(crate) struct Tells {
    /// Whose pages ask for something again, and for what.
    again: BTreeSet<(Again, String)>,
    events: Vec<(Topic, Event)>,
    /// What one of those hears who have a page open.
    lines: Vec<(Line, Event)>,
    /// Public links that ended, by their hash.
    links: Vec<String>,
    /// People who are no longer to be found as the writers of a tile, each with the tile.
    unnamed: Vec<(String, Vec<String>)>,
    /// Questions that are to go to somebody's phone.
    phones: Vec<(String, String)>,
    /// Questions that ended by themselves.
    over: Vec<String>,
    page: Option<Page>,
}

/// What a page has a list of, and asks for again when that changed. They are told in this order: the lists of what is shared
/// come before what follows from them.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Again {
    /// What the account shares.
    Shares,
    /// What others share with it.
    Shared,
    Asks,
    /// What people wish for in its tiles, and what it wishes for in others'.
    Wishes,
    Notices,
}

impl Again {
    fn event(self) -> Event {
        Event::changed(match self {
            Self::Shares => "shares",
            Self::Shared => "shared",
            Self::Asks => "asks",
            Self::Wishes => "wishes",
            Self::Notices => "notices",
        })
    }
}

/// What became of the owner's page.
enum Page {
    Changed,
    Ended,
}

impl Tells {
    /// These accounts' pages ask for this again.
    pub fn again<S: Into<String>>(&mut self, what: Again, accounts: impl IntoIterator<Item = S>) {
        self.again.extend(accounts.into_iter().map(|account| (what, account.into())));
    }

    /// What is shared with these accounts is another now, and what waits for them may be.
    pub fn shared<S: Into<String>>(&mut self, accounts: impl IntoIterator<Item = S>) {
        for account in accounts {
            let account = account.into();
            self.again(Again::Notices, [account.clone()]);
            self.again(Again::Shared, [account]);
        }
    }

    pub fn event(&mut self, account: &str, event: Event) {
        self.events.push((Topic::Account(account.into()), event));
    }

    /// Whoever has the public link with this hash open hears it.
    pub fn link(&mut self, hash: String, event: Event) {
        self.events.push((Topic::Link(hash.into()), event));
    }

    /// This one connection hears it.
    pub fn line(&mut self, line: Line, event: Event) {
        self.lines.push((line, event));
    }

    /// Whoever looks at the owner's page may see something else there.
    pub fn page(&mut self) {
        self.page.get_or_insert(Page::Changed);
    }

    /// The owner has no page any more, also where it is open.
    pub(crate) fn page_ended(&mut self) {
        self.page = Some(Page::Ended);
    }

    /// A public link shows nothing any more, also where it is open.
    pub(crate) fn link_ended(&mut self, hash: String) {
        self.links.push(hash);
    }

    /// The stored writers of the owner's tile become nobody where they are one of these.
    pub fn forget_writers(&mut self, tile: &str, persons: Vec<String>) {
        if !persons.is_empty() {
            self.unnamed.push((tile.to_owned(), persons));
        }
    }

    /// This question goes to this person's phone, where they have one.
    pub fn phone(&mut self, person: &str, question: &str) {
        self.phones.push((person.to_owned(), question.to_owned()));
    }

    /// This question ended by itself: what it is to enter in the tile is entered, and its asker is told.
    pub fn over(&mut self, question: &str) {
        self.over.push(question.to_owned());
    }

    /// Has all of it told once the change is kept, about the tiles of `owner`.
    pub(crate) fn once_kept(self, everyone: &Everyone<'_>, sharing: &Arc<Sharing>, owner: &str) -> Answer<()> {
        for (person, question) in &self.phones {
            sharing.channels.ask(everyone, person, question, AskedBy::Others)?;
        }
        let happened = everyone.logged();
        let (sharing, owner) = (Arc::clone(sharing), owner.to_owned());
        everyone.after(move || {
            let kit = &sharing.kit;
            for (tile, persons) in self.unnamed {
                // It is asked for here, so it is done before anything that is asked of the account from now on.
                let forgotten = kit.change(&owner, move |own| {
                    own.forget_writers(&tile, &persons)?;
                    Ok(())
                });
                sharing.aside("data.forget-writers", forgotten);
            }
            for (what, account) in self.again {
                kit.live.tell(&Topic::Account(account.into()), &what.event());
            }
            for (topic, event) in self.events {
                kit.live.tell(&topic, &event);
            }
            for (line, event) in self.lines {
                line.tell(&event);
            }
            let page = Topic::Page(owner.as_str().into());
            match self.page {
                Some(Page::Changed) => kit.live.tell(&page, &Event::changed("page")),
                Some(Page::Ended) => kit.live.end(&page),
                None => (),
            }
            for link in self.links {
                kit.live.end(&Topic::Link(link.into()));
            }
            for question in self.over {
                let this = Arc::clone(&sharing);
                sharing.aside("ask.enter-failed", async move { this.follow_up(&question).await });
            }
            for (kind, with) in happened.iter().filter_map(|code| means(code)) {
                kit.happened(kind, [("account", owner.as_str().into()), ("with", with.into())]);
            }
        });
        Ok(())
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
